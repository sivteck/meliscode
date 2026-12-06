import * as Electron from "electron";

export async function copyContextMenuImage(
  contents: Electron.WebContents,
  params: Electron.ContextMenuParams,
): Promise<void> {
  if (contents.isDestroyed()) return;
  contents.copyImageAt(params.x, params.y);
}
