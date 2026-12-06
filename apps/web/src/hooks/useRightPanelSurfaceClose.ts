import {
  AuthOrchestrationOperateScope,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useClosedViewStore } from "../closedViewStore";
import {
  selectThreadRightPanelState,
  useRightPanelStore,
  type RightPanelSurface,
} from "../rightPanelStore";
import { readThreadShell, waitForThreadShellRemoval } from "../state/entities";
import { readEnvironmentScope } from "../state/session";
import { threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { useStableCallback } from "./useStableCallback";

/**
 * Closing deletes a side chat that never ran.
 */
export function useRightPanelSurfaceClose(input: {
  readonly threadRef: ScopedThreadRef | null;
  readonly terminalLabelsById?: ReadonlyMap<string, string>;
}) {
  const { threadRef } = input;
  const deleteThread = useAtomCommand(threadEnvironment.delete, "side chat delete");
  const surfaces = useRightPanelStore(
    (state) => selectThreadRightPanelState(state.byThreadKey, threadRef).surfaces,
  );

  const releaseSurfaceResources = (ref: ScopedThreadRef, surface: RightPanelSurface) => {
    if (
      surface.kind === "thread" &&
      readThreadShell(scopeThreadRef(ref.environmentId, surface.threadId))?.lineage.sideChat ===
        true &&
      readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope)
    ) {
      const sideChatRef = scopeThreadRef(ref.environmentId, surface.threadId);
      void deleteThread({
        environmentId: ref.environmentId,
        input: { threadId: surface.threadId, onlyIfUnused: true },
      }).then(async (result) => {
        if (result._tag !== "Success" || !(await waitForThreadShellRemoval(sideChatRef))) return;
        useClosedViewStore.getState().forget({ kind: "panel-tab", threadRef: ref, surface });
      });
    }
  };

  const finishClose = (toClose: readonly RightPanelSurface[]) => {
    if (!threadRef) return;
    const store = useRightPanelStore.getState();
    const { activeSurfaceId, surfaces: openSurfaces } = selectThreadRightPanelState(
      store.byThreadKey,
      threadRef,
    );
    const openIds = new Set(openSurfaces.map((surface) => surface.id));
    const closingSurfaces = toClose.filter((surface) => openIds.has(surface.id));
    if (closingSurfaces.length === 0) return;
    store.closeSurfaces(
      threadRef,
      closingSurfaces.map((surface) => surface.id),
    );
    const releaseOrder = closingSurfaces.toSorted(
      (left, right) => Number(left.id === activeSurfaceId) - Number(right.id === activeSurfaceId),
    );
    for (const surface of releaseOrder) {
      releaseSurfaceResources(threadRef, surface);
    }
  };

  const closeSurface = useStableCallback((surface: RightPanelSurface) => finishClose([surface]));
  const closeOtherSurfaces = useStableCallback((surface: RightPanelSurface) =>
    finishClose(surfaces.filter((entry) => entry.id !== surface.id)),
  );
  const closeSurfacesToRight = useStableCallback((surface: RightPanelSurface) => {
    const surfaceIndex = surfaces.findIndex((entry) => entry.id === surface.id);
    if (surfaceIndex < 0) return;
    finishClose(surfaces.slice(surfaceIndex + 1));
  });
  const closeAllSurfaces = useStableCallback(() => finishClose(surfaces));
  const closeSelectedSurfaces = useStableCallback(finishClose);

  return {
    closeSurface,
    closeSelectedSurfaces,
    closeOtherSurfaces,
    closeSurfacesToRight,
    closeAllSurfaces,
  };
}
