import { InternalConnection, ConnectionClient } from "#lib/api/connection.js";
import { DiagnosticsExampleGame } from "#lib/app/diagnostics-example/index.js";
import { SchemaTestGame } from "#lib/app/schema-test/index.js";
import type { Registry } from "#lib/api/registry.svelte.js";
import { ContextTestGame } from "#lib/app/context-test/index.js";
import type { Session } from "#lib/app/session.svelte.js";
import { parseError } from "#lib/app/utils/index.js";
import { ResultAsync } from "neverthrow";
import { tick } from "svelte";
import { toast } from "svelte-sonner";

async function runBuiltInClient(
    label: string,
    idSuffix: string,
    registry: Registry,
    createGame: (client: ConnectionClient) => { lifecycle(): Promise<void> },
) {
    // timestamp reversed to make spotting differences easier (seconds at the start vs middle)
    const conn = new InternalConnection(`${Date.now().toString().reverse()}-${idSuffix}`, "v1");
    const game = createGame(new ConnectionClient(conn));

    await ResultAsync.fromPromise(
        (async () => {
            registry.createGame(conn);
            await tick();
            await conn.connect();
            await game.lifecycle();
        })(),
        parseError,
    ).orTee((error) => {
        toast.error(`${label} failed`, { description: error.message });
        if (!conn.closed) void conn.disconnect();
    });
}

export async function startSchemaTest(registry: Registry) {
    await runBuiltInClient("Schema Test", "schema-test", registry, (client) => new SchemaTestGame(client));
}

export async function startDiagnosticsExample(registry: Registry) {
    await runBuiltInClient("Diagnostics Example", "diagnostics-example", registry, (client) => new DiagnosticsExampleGame(client));
}

export async function startContextTest(session: Session) {
    await runBuiltInClient("Context Test", "context-test", session.registry, (client) => new ContextTestGame(client, session));
}
