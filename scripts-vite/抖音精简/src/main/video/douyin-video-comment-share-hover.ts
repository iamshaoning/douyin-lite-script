/**
 * 评论区「分享」面板悬停容错
 *
 * 视频详情页评论区点击评论下的「分享」后，抖音把分享面板渲染在分享按钮上方并按固定高度偏移，
 * 当按钮距评论区顶部较远时，面板与按钮之间会留出一段空白。
 * 抖音又在分享按钮容器上监听 onMouseLeave 关闭面板（焦点在输入框时除外），
 * 鼠标从按钮移向面板途中经过这段空白就会被判定为「离开容器」，面板刚弹出就被关掉。
 *
 * 这里在捕获阶段拦下这次 mouseout：只要指针还处在「分享按钮 + 分享面板」的联合矩形内，
 * 就不让 React 收到离开事件；指针彻底离开联合范围后，再补发一次 mouseout，
 * 让面板按抖音原有的交互逻辑正常关闭。
 */
import { DOMUtils } from "@/core/dom";

/** 矩形范围 */
interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** 被拦下的离开事件所属的分享按钮容器与面板 */
interface PendingLeave {
  /** 分享按钮所在容器（抖音在该元素上监听 onMouseLeave） */
  $container: HTMLElement;
  /** 分享面板（用于实时计算可见区域） */
  $panel: HTMLElement;
}

/** 联合区域向外扩展的像素，避免贴边移动时误判 */
const BRIDGE_PADDING = 8;

/** 当前被拦截、等待补发离开事件的容器与面板 */
let pendingLeave: PendingLeave | null = null;

/** 本模块补发的合成事件，处理时直接跳过，避免递归拦截 */
const syntheticEventSet = new WeakSet<Event>();

/** 判断坐标是否落在矩形内 */
function isPointInRect(rect: RectLike, x: number, y: number) {
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

/**
 * 取面板的可见范围
 *
 * 面板外层容器可能因内部元素绝对定位而尺寸为 0，因此改为合并自身与后代元素的实际矩形。
 */
function getPanelRect($panel: HTMLElement): RectLike | null {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  [$panel, ...Array.from($panel.querySelectorAll<HTMLElement>("*"))].forEach(($el) => {
    const rect = $el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }
    left = Math.min(left, rect.left);
    top = Math.min(top, rect.top);
    right = Math.max(right, rect.right);
    bottom = Math.max(bottom, rect.bottom);
  });
  if (!Number.isFinite(left)) {
    return null;
  }
  return { left, top, right, bottom };
}

/** 计算分享按钮与分享面板的联合区域（含少量外扩） */
function getBridgeRect($container: HTMLElement, $panel: HTMLElement): RectLike | null {
  const panelRect = getPanelRect($panel);
  if (panelRect == null) {
    return null;
  }
  const containerRect = $container.getBoundingClientRect();
  return {
    left: Math.min(panelRect.left, containerRect.left) - BRIDGE_PADDING,
    top: Math.min(panelRect.top, containerRect.top) - BRIDGE_PADDING,
    right: Math.max(panelRect.right, containerRect.right) + BRIDGE_PADDING,
    bottom: Math.max(panelRect.bottom, containerRect.bottom) + BRIDGE_PADDING,
  };
}

/** 取分享面板所属的分享按钮容器（结构：分享按钮容器 > 定位包装层 > 分享面板） */
function getShareContainer($panel: HTMLElement): HTMLElement | null {
  const $container = $panel.parentElement?.parentElement ?? null;
  if ($container == null || !$container.contains($panel)) {
    return null;
  }
  return $container;
}

export const DouYinVideoCommentShareHover = {
  /** 是否已初始化 */
  $inited: false,
  init() {
    if (this.$inited) {
      return;
    }
    this.$inited = true;
    DOMUtils.on(document, "mouseout", (event) => this.handleMouseOut(event), {
      capture: true,
      overrideTarget: false,
    });
    DOMUtils.on(document, "mousemove", (event) => this.handleMouseMove(event), {
      capture: true,
      overrideTarget: false,
    });
  },
  /**
   * 鼠标离开分享按钮容器时，若指针仍在按钮与面板之间，先拦下这次事件
   *
   * 拦下后 React 不会触发 onMouseLeave，面板得以保持打开，
   * 等待后续 mousemove 判断用户是移向面板还是移向别处。
   */
  handleMouseOut(event: Event) {
    if (syntheticEventSet.has(event)) {
      return;
    }
    const $target = event.target;
    if (!($target instanceof Element)) {
      return;
    }
    const $commentItem = $target.closest('[data-e2e="comment-item"]');
    if ($commentItem == null) {
      return;
    }
    const $panel = $commentItem.querySelector<HTMLElement>('[data-e2e="video-share-container"]');
    if ($panel == null || !$panel.isConnected) {
      return;
    }
    const $container = getShareContainer($panel);
    if ($container == null || !$container.contains($target)) {
      return;
    }
    const relatedTarget = (event as MouseEvent).relatedTarget;
    if (relatedTarget instanceof Node && $container.contains(relatedTarget)) {
      // 仍在分享按钮容器内部移动，交给抖音原有逻辑处理
      return;
    }
    const bridgeRect = getBridgeRect($container, $panel);
    if (bridgeRect == null) {
      return;
    }
    const { clientX, clientY } = event as MouseEvent;
    if (!isPointInRect(bridgeRect, clientX, clientY)) {
      return;
    }
    event.stopPropagation();
    pendingLeave = { $container, $panel };
  },
  /**
   * 指针移动时跟踪挂起的离开事件
   *
   * 指针离开「分享按钮 + 分享面板」联合区域后，补发一次 mouseout，
   * 让面板按抖音原有逻辑关闭，避免鼠标移到远处后面板仍然悬着。
   */
  handleMouseMove(event: Event) {
    if (pendingLeave == null) {
      return;
    }
    const { $container, $panel } = pendingLeave;
    if (!$panel.isConnected || !$container.isConnected) {
      pendingLeave = null;
      return;
    }
    const { clientX, clientY } = event as MouseEvent;
    if (isPointInRect($container.getBoundingClientRect(), clientX, clientY)) {
      // 指针又回到容器内部（分享面板或分享按钮），无需再补发
      pendingLeave = null;
      return;
    }
    const bridgeRect = getBridgeRect($container, $panel);
    if (bridgeRect != null && isPointInRect(bridgeRect, clientX, clientY)) {
      return;
    }
    pendingLeave = null;
    const $related = document.elementFromPoint(clientX, clientY);
    const syntheticEvent = new MouseEvent("mouseout", {
      bubbles: true,
      cancelable: true,
      clientX,
      clientY,
      relatedTarget: $related != null && $related !== $container ? $related : null,
    });
    syntheticEventSet.add(syntheticEvent);
    $container.dispatchEvent(syntheticEvent);
  },
};
