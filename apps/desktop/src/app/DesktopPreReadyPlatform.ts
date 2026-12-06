import * as ElectronProtocol from "../electron/ElectronProtocol.ts";

// Scheme privileges must be registered before Electron emits ready.
export const layer = ElectronProtocol.layerSchemePrivileges;
