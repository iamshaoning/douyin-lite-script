/**
 * 视频播放器增强
 *
 * 提供暂停弹窗自动关闭、视频文案可选中、评论区时间跳转、
 * 点赞/评论/收藏/分享完整数量显示以及指定清晰度等能力。
 */
import { $, $$, DOMUtils, addStyle, isScriptNode } from "@/core/dom";
import { unsafeWindow } from "@/core/gm";
import { log } from "@/core/log";
import { toast } from "@/core/toast";
import { utils } from "@/core/utils";
import { DouYinRouter } from "@/router/douyin-router";
import { Panel } from "@/setting/panel";
import { getDynamicValue } from "@/setting/value";
import type { DouYinVideoAwemeInfoWithDOM } from "@/types/douyin-video-type";

/**
 * 把秒数格式化为 `时钟:分:秒`
 */
function parseDuration(duration: number) {
  const zeroPadding = function (num: number) {
    if (num < 10) {
      return `0${num}`;
    } else {
      return num;
    }
  };
  if (duration < 60) {
    return `0:${zeroPadding(duration)}`;
  } else if (duration < 3600) {
    const minutes = Math.floor(duration / 60);
    const seconds = duration % 60;
    return `${minutes}:${zeroPadding(seconds)}`;
  } else {
    const hours = Math.floor(duration / 3600);
    const minutes = Math.floor(duration / 60) % 60;
    const seconds = duration % 60;
    return `${hours}:${zeroPadding(minutes)}:${zeroPadding(seconds)}`;
  }
}

export const DouYinVideoPlayer = {
  /** 「指定清晰度」是否已成功写入 sessionStorage */
  $qualityApplied: false,
  /** 「指定清晰度」是否已确认失败（配置的清晰度不在支持列表中，或写入未成功） */
  $qualityFailed: false,
  init() {
    DOMUtils.onReady(() => {
      // 清晰度只写入 sessionStorage，没有可托管的资源，因此用 `Panel.exec` 自定义执行判断注册，
      // 功能自检才能发现它；不能用 `execMenuOnce`，其默认判断会把「智能」（值为 0）当成关闭，回调根本不执行
      Panel.exec(
        "dy-video-chooseVideoDefinition",
        () => {
          return this.chooseQuality(Panel.getValue("dy-video-chooseVideoDefinition"));
        },
        () =>
          DouYinRouter.isIndex() &&
          !DouYinRouter.isJingxuan() &&
          Panel.getValue<number>("dy-video-chooseVideoDefinition") !== -999,
        true
      ).then((result) => {
        // 换视频后需要重新写入清晰度，而 `once` 缓存会阻止回调重跑，因此监听 url 变化重载
        if (result) {
          Panel.addUrlChangeWithExecMenuOnceListener("dy-video-chooseVideoDefinition", () => {
            result.reload();
          });
        }
      });
      // 暂停弹窗检测、评论区时间跳转、完整数量显示都依赖 `mutationObserverBySelector` 观察播放器、
      // 评论区等节点，这些节点在站内跳转时会被整体替换，观察随之失效，因此监听 url 变化重载；
      // 当前不在主站播放器相关页面时直接跳过，避免在直播等页面做无意义的观察
      Panel.execMenuOnce(
        "dy-video-waitToRemovePauseDialog",
        () => {
          if (!DouYinRouter.isIndex() || DouYinRouter.isJingxuan()) {
            return;
          }
          return this.waitToRemovePauseDialog();
        },
        void 0,
        true
      );
      // 该功能基于 document 事件委托 + 全局样式，节点被替换后依然有效，无需监听 url 变化
      Panel.execMenuOnce("dy-video-allowSelectTitleText", () => {
        return this.allowSelectTitleText();
      });
      Panel.execMenuOnce(
        "dy-video-commentTimeJump",
        () => {
          if (!DouYinRouter.isIndex() || DouYinRouter.isJingxuan()) {
            return;
          }
          return this.commentTimeJump();
        },
        void 0,
        true
      );
      Panel.execMenuOnce(
        "dy-video-showLikeCommentCollectShareCount",
        () => {
          if (!DouYinRouter.isIndex() || DouYinRouter.isJingxuan()) {
            return;
          }
          return this.showCompleteLikeCommentCollectShareCount();
        },
        void 0,
        true
      );
    });
  },
  /**
   * 信息区域
   *
   * 长时间无操作，已暂停播放
   */
  waitToRemovePauseDialog() {
    /** 已提示过「出现弹窗」的节点，弹窗未消失时 DOM 每次变动都会重复命中同一节点，避免提示刷屏 */
    const notifiedSet = new WeakSet<HTMLElement>();
    /** 已成功调用关闭函数的节点 */
    const closedSet = new WeakSet<HTMLElement>();
    /**
     * 检测并关闭弹窗
     * @param $ele
     * @param from 检测来源
     */
    const checkDialogToClose = ($ele: HTMLElement, from: string) => {
      // 脚本自己注入的节点（提示框、设置面板等）的文本也会包含关键词，必须跳过，否则会自我触发形成死循环
      if (isScriptNode($ele)) {
        return;
      }
      const eleText = DOMUtils.text($ele);
      if (!eleText.includes("长时间无操作") || !eleText.includes("暂停播放")) {
        return;
      }
      if (closedSet.has($ele)) {
        return;
      }
      if (!notifiedSet.has($ele)) {
        notifiedSet.add($ele);
        toast.info(`检测${from}：出现【长时间无操作，已暂停播放】弹窗`);
      }
      let closeDialogFn: Function | null | undefined = null;
      const $rect = utils.getReactInstance($ele);
      // 弹窗可能挂载在 React portal 上，优先沿 reactContainer 下钻
      if (typeof $rect.reactContainer === "object" && $rect.reactContainer != null) {
        closeDialogFn =
          utils.queryProperty($rect.reactContainer, (obj) => {
            if (typeof obj?.["onClose"] === "function") {
              return {
                isFind: true,
                data: obj["onClose"],
              };
            } else if (typeof obj?.["memoizedProps"]?.["onClose"] === "function") {
              return {
                isFind: true,
                data: obj["memoizedProps"]["onClose"],
              };
            } else {
              // 未找到，进入下一层
              return {
                isFind: false,
                data: obj?.["child"],
              };
            }
          }) ?? $rect?.reactContainer?.memoizedState?.element?.props?.children?.props?.onClose;
      }
      // 兜底：沿 reactProps 的 props.children 下钻
      if (typeof closeDialogFn !== "function" && typeof $rect.reactProps === "object" && $rect.reactProps != null) {
        closeDialogFn = utils.queryProperty($rect.reactProps, (obj) => {
          if (typeof obj?.["props"]?.["onClose"] === "function") {
            return {
              isFind: true,
              data: obj["props"]["onClose"],
            };
          } else {
            // 未找到，进入下一层
            const children = obj?.["props"]?.["children"] ?? obj?.["children"];
            return {
              isFind: false,
              data: Array.isArray(children) ? children[0] : children,
            };
          }
        });
      }
      // 兜底：沿 reactFiber 的 return 上溯
      if (typeof closeDialogFn !== "function" && typeof $rect.reactFiber === "object" && $rect.reactFiber != null) {
        closeDialogFn = utils.queryProperty($rect.reactFiber, (obj) => {
          if (typeof obj?.["onClose"] === "function") {
            return {
              isFind: true,
              data: obj["onClose"],
            };
          } else if (typeof obj?.["memoizedProps"]?.["onClose"] === "function") {
            return {
              isFind: true,
              data: obj["memoizedProps"]["onClose"],
            };
          } else {
            // 未找到，进入下一层
            return {
              isFind: false,
              data: obj?.["return"],
            };
          }
        });
      }
      if (typeof closeDialogFn === "function") {
        closedSet.add($ele);
        closeDialogFn();
        toast.success(`检测${from}：调用函数关闭【长时间无操作，已暂停播放】弹窗`);
      }
    };
    const waitToRemovePauseDialog = getDynamicValue("dy-video-waitToRemovePauseDialog");
    // 弹窗除了挂在播放器容器内，也可能由框架渲染到 body 级浮层或 Semi portal 上，
    // 因此三类位置都要扫描
    const lockFn = new utils.LockFunction(() => {
      if (!waitToRemovePauseDialog.value) {
        return;
      }
      $$<HTMLDivElement>(`.basePlayerContainer xg-bar.xg-right-bar + div`).forEach(($el) => {
        checkDialogToClose($el, "1");
      });
      $$<HTMLElement>(`.basePlayerContainer div:has(>div):contains("长时间无操作")`).forEach(($el) => {
        checkDialogToClose($el, "2");
      });
      $$<HTMLElement>(`.semi-portal > div:contains("长时间无操作")`).forEach(($el) => {
        checkDialogToClose($el, "3");
      });
      $$<HTMLDivElement>(`body > div:not([id="root"]):not(:empty):contains("长时间无操作")`).forEach(($el) => {
        checkDialogToClose($el, "4");
      });
    }, 400);
    // 播放器容器会被推荐流的虚拟列表整体替换，观察一旦绑定到旧节点就会永久失效，
    // 因此额外观察 #slidelist、.semi-portal 等稳定节点，避免弹窗出现在新节点里却无人触发扫描
    const observer = utils.mutationObserverBySelector(
      [".basePlayerContainer", "#slidelist", ".semi-portal", "body > div[elementtiming='element-timing']"],
      {
        config: {
          subtree: true,
          childList: true,
        },
        immediate: true,
        callback: () => {
          lockFn.run();
        },
      }
    );
    return [
      () => {
        observer?.disconnect();
      },
      waitToRemovePauseDialog.destroy,
    ];
  },
  /**
   * 解除视频文案复制限制
   */
  allowSelectTitleText() {
    const listener = DOMUtils.on(
      document,
      ["pointerdown", "pointerup"],
      '.video-info-detail[data-e2e="video-info"] .title[data-e2e="video-desc"]',
      (evt) => {
        DOMUtils.preventEvent(evt, true);
      },
      { capture: true, overrideTarget: false }
    );

    return [
      addStyle(/*css*/ `
      .video-info-detail[data-e2e="video-info"] .title[data-e2e="video-desc"]{
        user-select: all !important;
        pointer-events: auto !important;
      }
      `),
      () => {
        listener.off();
      },
    ];
  },
  /**
   * 评论区时间可跳转
   */
  commentTimeJump() {
    const transformTime = (time: string) => {
      const timeArr = time.split(":");
      if (timeArr.length !== 2 && timeArr.length !== 3) {
        return;
      }
      const second = parseInt(timeArr[timeArr.length - 1]);
      const minute = parseInt(timeArr[timeArr.length - 2]);
      const hour = timeArr.length === 3 ? parseInt(timeArr[0]) : 0;
      const timeStamp = hour * 60 * 60 + minute * 60 + second;
      return timeStamp;
    };

    // HH:MM:SS 与 MM:SS 合并成一条正则、只做一次替换：若分两次替换，HH:MM:SS 替换出的
    // `12:34:56` 会被 MM:SS 再匹配一次，产生嵌套 span，点击时取到的是内层错误时间。
    // 带 g 的正则带 lastIndex 状态，复用会互相干扰，因此检测与替换各用一份
    const timeRegExpSource = "\\d{1,2}:[0-5][0-9]:[0-5][0-9]|[0-5]?[0-9]:[0-5][0-9]";
    const timeRegExpSearch = new RegExp(timeRegExpSource);
    const timeRegExpGlobal = new RegExp(timeRegExpSource, "g");
    // 处理单个评论元素
    const processCommentElement = ($comment: Element) => {
      // 检查是否已经处理过
      if ($comment.hasAttribute("data-dy-time-processed")) {
        return;
      }

      // 标记为已处理，避免重复处理
      $comment.setAttribute("data-dy-time-processed", "true");

      // 递归查找所有包含时间的文本节点
      const walker = document.createTreeWalker($comment, NodeFilter.SHOW_TEXT, {
        acceptNode: (node) => {
          const text = node.textContent || "";
          if (!timeRegExpSearch.test(text)) {
            return NodeFilter.FILTER_REJECT;
          }
          // 用户名等标题文本里也可能出现 `12:34` 这类内容，不能替换成可点击的时间
          if (node.parentElement?.closest("[data-click-from='title']")) {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_ACCEPT;
        },
      });

      const textNodes: Text[] = [];
      let node;
      while ((node = walker.nextNode())) {
        textNodes.push(node as Text);
      }

      textNodes.forEach((textNode) => {
        const originalText = textNode.textContent || "";

        let hasTimeMatch = false;
        const processedText = originalText.replace(timeRegExpGlobal, (match) => {
          const timestamp = transformTime(match);
          if (typeof timestamp === "number" && !isNaN(timestamp)) {
            hasTimeMatch = true;
            return `<span class="dy-comment-time" data-time="${timestamp}">${match}</span>`;
          }
          return match;
        });

        // 只有当文本实际发生变化时才替换
        if (hasTimeMatch && processedText !== originalText) {
          const wrapper = DOMUtils.createElement("span", {
            innerHTML: processedText,
          });

          const parent = textNode.parentNode;
          if (parent) {
            parent.replaceChild(wrapper, textNode);
          }
        }
      });
    };
    // 点击时间戳处理
    const handleTimeClick = (event: Event, $click?: HTMLElement) => {
      if (!$click) {
        return;
      }
      DOMUtils.preventEvent(event);
      const timeStr = $click.getAttribute("data-time") || "0";
      const jumpTimeDuration = parseInt(timeStr);
      if (!isNaN(jumpTimeDuration) && jumpTimeDuration >= 0) {
        let $video: HTMLVideoElement | null = null;
        if (DouYinRouter.isVideo()) {
          // 单个video下
          const $videoContainer = $click.closest('[data-e2e="video-detail"]');
          if (!$videoContainer) {
            toast.error("未找到视频容器");
            return;
          }
          $video = $videoContainer.querySelector<HTMLVideoElement>('[data-e2e="player-container"] video');
        } else {
          const $videoContainer = $click.closest(".sliderVideo") || $click.closest('[data-e2e="feed-active-video"]');
          if (!$videoContainer) {
            toast.error("未找到视频容器");
            return;
          }
          $video = $videoContainer.querySelector<HTMLVideoElement>("video");
        }
        if (!$video) {
          toast.error("未找到视频元素");
          return;
        }
        const jumpTimeDurationStr = parseDuration(jumpTimeDuration);
        if (jumpTimeDuration > $video.duration) {
          toast.error(`该跳转时间超出视频最大播放时长: ${timeStr} => ${jumpTimeDurationStr}`);
          return;
        }
        $video.currentTime = jumpTimeDuration;
      }
    };
    // 添加点击事件监听
    const listener = DOMUtils.on(document, "click", ".dy-comment-time", handleTimeClick, {
      capture: true,
      overrideTarget: false,
    });
    // 只观察评论区，评论区滚动时变动频繁，加锁限频避免高频全量扫描
    const lockFn = new utils.LockFunction(() => {
      if (DouYinRouter.isLive()) return;
      const $commentItems = $$('[data-e2e="comment-item"]:not([data-dy-time-processed])');
      $commentItems.forEach(($commentItem) => {
        processCommentElement($commentItem);
      });
    }, 400);
    const observer = utils.mutationObserverBySelector(['[data-e2e="comment-list"]'], {
      config: {
        subtree: true,
        childList: true,
      },
      immediate: true,
      callback: () => {
        lockFn.run();
      },
    });
    // 低频轮询兜底：评论区滚动时 400ms 的加锁会丢弃锁窗口内的变动，
    // 评论面板重建瞬间的变动也可能被错过；轮询始终按当前 DOM 扫描，保证新增评论最终都会被处理
    const timer = setInterval(() => {
      if (document.hidden) {
        return;
      }
      lockFn.run();
    }, 1000);
    return [
      addStyle(/*css*/ `
        .dy-comment-time{
          cursor: pointer;
          color: #48a4ff !important;
          text-decoration: none;
          margin-right: .2em;
        }
      `),
      () => {
        clearInterval(timer);
        listener.off();
        observer?.disconnect();
        $$('[data-e2e="comment-item"][data-dy-time-processed]').forEach(($commentItem) => {
          $commentItem.removeAttribute("data-dy-time-processed");
        });
        $$('[data-e2e="comment-item"] .dy-comment-time').forEach(($time) => {
          DOMUtils.html($time, DOMUtils.text($time));
        });
      },
    ];
  },
  /**
   * 显示点赞、评论、收藏、分享的具体数量
   */
  showCompleteLikeCommentCollectShareCount() {
    // 只观察承载视频卡片的容器，避免页面任一变动都触发回调
    const lockFn = new utils.LockFunction(() => {
      [...$$(".basePlayerContainer:not([data-show-full-count])")].forEach(($basePlayerContainer) => {
        const basePlayerContainerReactFiber = utils.getReactInstance($basePlayerContainer)?.reactFiber;
        if (!basePlayerContainerReactFiber) {
          log.error("获取rectFiber属性失败", { $basePlayerContainer, basePlayerContainerReactFiber });
          return;
        }
        const awemeInfo = utils.queryProperty<DouYinVideoAwemeInfoWithDOM>(basePlayerContainerReactFiber, (target) => {
          if (typeof target.memoizedProps === "object" && target.memoizedProps != null) {
            if (typeof target.memoizedProps.awemeInfo === "object" && target.memoizedProps.awemeInfo != null) {
              return {
                isFind: true,
                data: target.memoizedProps.awemeInfo,
              };
            } else {
              if (typeof target.return === "object" && target.return != null) {
                return {
                  isFind: false,
                  data: target.return,
                };
              } else {
                return {
                  isFind: false,
                  data: null,
                };
              }
            }
          } else {
            return {
              isFind: false,
              data: null,
            };
          }
        });
        if (!awemeInfo) {
          log.error("获取awemeInfo属性失败", { $basePlayerContainer, basePlayerContainerReactFiber });
          return;
        }
        const stats = (awemeInfo as Partial<DouYinVideoAwemeInfoWithDOM>).stats;
        if (!stats) {
          log.error("获取stats属性失败", { $basePlayerContainer, awemeInfo });
          return;
        }

        // 在单个视频页面，点赞、评论、收藏、分享按钮不在右侧，在视频下面
        let $digg: HTMLElement | undefined | null,
          $comment: HTMLElement | undefined | null,
          $collect: HTMLElement | undefined | null,
          $share: HTMLElement | undefined | null;
        if (DouYinRouter.isVideo()) {
          // 所以这里单独处理
          $digg = $(
            '[data-e2e="detail-video-info"] div:has(>[data-e2e="video-share-icon-container"]) > div:nth-child(1) > span:not(:has(>*))'
          );
          $comment = $(
            '[data-e2e="detail-video-info"] div:has(>[data-e2e="video-share-icon-container"]) > div:nth-child(2) > span:not(:has(>*))'
          );
          $collect = $(
            '[data-e2e="detail-video-info"] div:has(>[data-e2e="video-share-icon-container"]) > div:nth-child(3) > span:not(:has(>*))'
          );
          $share = $(
            '[data-e2e="detail-video-info"] div:has(>[data-e2e="video-share-icon-container"]) > div:nth-child(4) > span:not(:has(>*))'
          );
        } else {
          $digg = $basePlayerContainer.querySelector<HTMLElement>(
            '[data-e2e="video-player-digg"] > div:last-child:not(:has(>*))'
          );
          $comment = $basePlayerContainer.querySelector<HTMLElement>(
            '[data-e2e="feed-comment-icon"] > div:last-child:not(:has(>*))'
          );
          $collect = $basePlayerContainer.querySelector<HTMLElement>(
            '[data-e2e="video-player-collect"] > div:last-child:not(:has(>*))'
          );
          $share = $basePlayerContainer.querySelector<HTMLElement>(
            '[data-e2e="video-player-share"] > div:last-child:not(:has(>*))'
          );
        }

        // 至少写入一项后才打标记：四项都没找到说明选择器可能已失效（如页面改版），
        // 不打标记则后续 DOM 变动时仍会重试，而不是永久沉默
        let hasApplied = false;
        if ($digg) {
          DOMUtils.text($digg, stats.diggCount);
          hasApplied = true;
        }
        if ($comment) {
          DOMUtils.text($comment, stats.commentCount);
          hasApplied = true;
        }
        if ($collect) {
          DOMUtils.text($collect, stats.collectCount);
          hasApplied = true;
        }
        if ($share) {
          DOMUtils.text($share, stats.shareCount);
          hasApplied = true;
        }
        if (!hasApplied) {
          log.error("未找到点赞/评论/收藏/分享数量元素", { $basePlayerContainer });
          return;
        }
        $basePlayerContainer.setAttribute("data-show-full-count", "true");
      });
    }, 400);
    const observer = utils.mutationObserverBySelector(["#slidelist", '[data-e2e="video-detail"]'], {
      config: {
        subtree: true,
        childList: true,
      },
      immediate: true,
      callback: () => {
        lockFn.run();
      },
    });

    return () => {
      observer?.disconnect();
      // 清掉标记，重新开启功能时才会重新处理（关闭功能不还原已显示的数字）
      $$(".basePlayerContainer[data-show-full-count]").forEach(($basePlayerContainer) => {
        $basePlayerContainer.removeAttribute("data-show-full-count");
      });
    };
  },
  /**
   * 指定视频清晰度
   *
   * 直接操作播放器自带的清晰度菜单：按档位像素高度匹配可用项，
   * 当前视频不支持目标档位时自动选择较低档位，均不可用时使用智能。
   * 用户手动点过清晰度后不再自动接管该播放器。
   *
   * @param mode 清晰度
   */
  chooseQuality(mode = 0) {
    log.info("选择视频清晰度: " + mode);
    /** 设置项 -> 允许的最大像素高度（0 表示智能/自动） */
    const maxHeightMap: Record<number, number> = {
      [-2]: 2160,
      [-1]: 1440,
      0: 0,
      1: 1080,
      2: 720,
      3: 540,
      4: 360,
    };
    const maxHeight = maxHeightMap[mode];
    if (maxHeight == null) {
      // 「无」或未知档位，不使用该功能
      DouYinVideoPlayer.$qualityApplied = false;
      DouYinVideoPlayer.$qualityFailed = false;
      return;
    }
    /** 清晰度菜单按钮（不同版本播放器分别是 xg-icon / dy-icon） */
    const MENU_SELECTOR = "xg-icon.xgplayer-playclarity-setting, dy-icon.douyin-player-playclarity-setting";
    /** 菜单内的清晰度选项 */
    const OPTION_SELECTOR = ".gear .virtual > .item";
    /** 档位名称 -> 像素高度（没有像素标识时作为兜底） */
    const namedHeights = new Map<string, number>([
      ["2K", 1440],
      ["4K", 2160],
      ["8K", 4320],
      ["高清", 1080],
      ["清晰", 720],
      ["流畅", 540],
      ["极速", 360],
      ["智能", 0],
      ["自动", 0],
    ]);
    /** 解析档位高度 */
    const getHeight = (label: string) => {
      const pixels = /(\d{3,4})\s*P\b/i.exec(label);
      if (pixels) return Number(pixels[1]);
      const kilo = /\b([248])\s*K\b/i.exec(label);
      return namedHeights.get(kilo ? `${kilo[1]}K` : label.trim()) ?? -1;
    };
    /** 是否可用（未禁用、非登录/会员/付费项） */
    const isAvailable = ($item: HTMLElement) =>
      !$item.matches('[disabled], [aria-disabled="true"], .disabled') &&
      !$item.querySelector('.login, .loginV2, [aria-disabled="true"]') &&
      !/登录|会员专享|付费/.test($item.textContent || "");
    /** 元素是否可见（用于排除预加载的离屏播放器） */
    const isVisible = ($el: Element) => {
      const rect = $el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const style = getComputedStyle($el);
      return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity || "1") > 0;
    };
    /** 获取当前正在观看的播放器的清晰度菜单 */
    const getActiveMenu = (): HTMLElement | null => {
      const getPlayer = ($menu: Element) =>
        $menu.closest<HTMLElement>(".xgplayer, .douyin-player, .basePlayerContainer");
      /** 播放器是否在视口内（排除预加载的离屏播放器） */
      const isInViewport = ($player: HTMLElement) => {
        const rect = $player.getBoundingClientRect();
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          rect.bottom > 0 &&
          rect.top < window.innerHeight &&
          rect.right > 0 &&
          rect.left < window.innerWidth
        );
      };
      const $menuList = $$<HTMLElement>(MENU_SELECTOR).filter(($menu) => {
        const $player = getPlayer($menu);
        if ($player == null || $player.closest('[data-e2e="feed-live"]')) return false;
        return isVisible($player) && isInViewport($player);
      });
      if ($menuList.length === 0) return null;
      // 优先推荐流里当前正在观看的视频
      const $activeMenu = $menuList.find(($menu) => $menu.closest('[data-e2e="feed-active-video"]'));
      if ($activeMenu != null) return $activeMenu;
      // 视频详情页
      const $detailMenu = $menuList.find(($menu) => $menu.closest('[data-e2e="video-detail"]'));
      if ($detailMenu != null) return $detailMenu;
      // 其余页面（搜索等）优先正在播放的视频
      for (const $menu of $menuList) {
        const $video = getPlayer($menu)?.querySelector("video");
        if ($video != null && !$video.paused) return $menu;
      }
      return $menuList[0] ?? null;
    };
    /** 每个菜单按钮的接管状态 */
    const stateMap = new WeakMap<
      Element,
      { key: string; manual: boolean; target: string; attempts: number; retryAt: number }
    >();
    const getState = ($menu: Element) => {
      const key =
        Array.from($menu.classList).find((name) => name.includes("playclarity-setting-unique-")) ??
        $menu.closest("[data-e2e-vid]")?.getAttribute("data-e2e-vid") ??
        location.href;
      let state = stateMap.get($menu);
      if (state == null || state.key !== key) {
        state = { key, manual: false, target: "", attempts: 0, retryAt: 0 };
        stateMap.set($menu, state);
      }
      return state;
    };
    /** 应用清晰度 */
    const apply = () => {
      if (document.hidden) return;
      const $menu = getActiveMenu();
      if ($menu == null) return;
      const state = getState($menu);
      if (state.manual) return;
      const $best = $$<HTMLElement>(OPTION_SELECTOR, $menu)
        .filter(isAvailable)
        .map(($item) => ({
          $item,
          height: getHeight(($item.textContent || "").trim()),
          hdr: /HDR/i.test($item.textContent || ""),
        }))
        .filter(({ height }) => height >= 0 && height <= maxHeight)
        .sort((a, b) => b.height - a.height || Number(a.hdr) - Number(b.hdr))[0];
      if ($best == null) return;
      if ($best.$item.classList.contains("selected")) {
        DouYinVideoPlayer.$qualityApplied = true;
        DouYinVideoPlayer.$qualityFailed = false;
        return;
      }
      const label = ($best.$item.textContent || "").trim();
      if (state.target !== label) {
        state.target = label;
        state.attempts = 0;
        state.retryAt = 0;
      }
      if (state.attempts >= 3 || performance.now() < state.retryAt) return;
      state.attempts++;
      state.retryAt = performance.now() + 2500;
      $best.$item.click();
      DouYinVideoPlayer.$qualityApplied = true;
      DouYinVideoPlayer.$qualityFailed = false;
      log.success("设置当前视频的清晰度: " + label);
    };
    // 用户手动点过清晰度选项后，不再自动接管该播放器
    const manualListener = DOMUtils.on(
      document,
      "click",
      OPTION_SELECTOR,
      (event, $item) => {
        if (!event.isTrusted || $item == null) return;
        const $menu = $item.closest<HTMLElement>(MENU_SELECTOR);
        if ($menu == null || !isAvailable($item)) return;
        getState($menu).manual = true;
      },
      { capture: true, overrideTarget: false }
    );
    const playingListener = DOMUtils.on(document, "playing", apply, { capture: true });
    const visibilityListener = DOMUtils.on(document, "visibilitychange", apply);
    apply();
    const timer = window.setInterval(apply, 1000);
    return [manualListener.off, playingListener.off, visibilityListener.off, () => window.clearInterval(timer)];
  },
};
