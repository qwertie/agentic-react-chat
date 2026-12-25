import type { RpcMethods } from '../rpc.js';
import type { RemoteScriptInput, RemoteScriptResult, RemoteWorkspaceTransport } from './remote-workspace.js';

const PLAIN_METHODS = ['listFiles', 'readFiles', 'writeFiles', 'deleteFile', 'searchWorkspace', 'getBranch'] as const;

/** Calls a method on another computer (`RpcClient.call`). */
type Call = <T>(method: string, args?: readonly unknown[], signal?: AbortSignal) => Promise<T>;

/** Makes the methods, for `serveRpc`, through which a `makeRpcWorkspace` elsewhere uses `workspace`. */
export function getWorkspaceMethods(workspace: RemoteWorkspaceTransport): RpcMethods {
    const plain = PLAIN_METHODS.map(name => [`workspace.${name}`, workspace[name]]);
    return {
        ...Object.fromEntries(plain) as RpcMethods,
        'workspace.runScript'(this: AbortSignal, input: RemoteScriptInput) {
            return workspace.runScript?.({ ...input, signal: this });
        },
    };
}

/** Makes the transport of a `makeRemoteWorkspacePlugin` whose folders are on another computer, which
 *  serves `getWorkspaceMethods`. */
export function makeRpcWorkspace(call: Call): RemoteWorkspaceTransport {
    return {
        listFiles: (...args) => call('workspace.listFiles', args),
        readFiles: (...args) => call('workspace.readFiles', args),
        writeFiles: (...args) => call('workspace.writeFiles', args),
        deleteFile: (...args) => call('workspace.deleteFile', args),
        searchWorkspace: (...args) => call('workspace.searchWorkspace', args),
        getBranch: (...args) => call('workspace.getBranch', args),
        runScript: ({ signal, ...input }) => call<RemoteScriptResult>('workspace.runScript', [input], signal),
    };
}
