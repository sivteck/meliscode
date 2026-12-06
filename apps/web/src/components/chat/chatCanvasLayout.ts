export interface PreviewMiniPlayerFrame {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ChatCanvasPreview {
  readonly key: string;
  readonly width: number | null;
  readonly position: { readonly x: number; readonly y: number } | null;
  readonly source: { readonly width: number; readonly height: number };
}

export const DETAILS_CARD_CLEARANCE = 32;

export function resolveChatCanvasLayout({
  container,
  padding = 48,
  maxChatWidth = 768,
  maxHtmlPreviewWidth = maxChatWidth,
  detailsCard = null,
}: {
  container: { readonly width: number; readonly height: number };
  preview: ChatCanvasPreview | null;
  padding?: number;
  maxChatWidth?: number;
  maxHtmlPreviewWidth?: number;
  minChatWidth?: number;
  composerHeight?: number;
  detailsCard?: { readonly left: number; readonly right: number; readonly bottom: number } | null;
  findBar?: { readonly left: number; readonly right: number; readonly bottom: number } | null;
}) {
  const centeredWidth = Math.max(0, Math.min(maxChatWidth, container.width - padding * 2));
  const laneRight = detailsCard
    ? detailsCard.left - DETAILS_CARD_CLEARANCE
    : container.width - padding;
  const normalWidth = Math.max(0, Math.min(centeredWidth, laneRight - padding));
  const canvasCenterLeft = (container.width - normalWidth) / 2;
  const normalLeft = Math.max(padding, Math.min(canvasCenterLeft, laneRight - normalWidth));
  const chat = {
    left: normalLeft,
    width: normalWidth,
    insetStart: 0,
    insetEnd: Math.max(0, container.width - normalLeft * 2 - normalWidth),
  };
  const htmlPreviewWidth = Math.min(maxHtmlPreviewWidth, laneRight - padding);
  const htmlPreview =
    htmlPreviewWidth > chat.width
      ? {
          left: Math.max(
            padding,
            Math.min(chat.left + (chat.width - htmlPreviewWidth) / 2, laneRight - htmlPreviewWidth),
          ),
          width: htmlPreviewWidth,
        }
      : { left: chat.left, width: chat.width };
  return {
    chat,
    htmlPreview,
    frame: null as PreviewMiniPlayerFrame | null,
    overlapsChat: false,
    overlapsDetailsCard: false,
  };
}
