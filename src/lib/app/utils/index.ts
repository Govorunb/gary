import type { Attachment } from "svelte/attachments";
import { ok, err, ResultAsync, type Result, Ok, Err, errAsync } from "neverthrow";
import { invoke, isTauri, type InvokeArgs, type InvokeOptions } from "@tauri-apps/api/core";
import { on } from "svelte/events";
import { listen, type EventCallback, type UnlistenFn } from "@tauri-apps/api/event";
import type { Dayjs } from "dayjs";
import { dev } from "$app/env";
// import { isTauri } from "@tauri-apps/api/core";
import { toast } from "svelte-sonner";
export * from "./zod";
export * from "./default-map";
export * from "./json-schema-faker.svelte";
export * from "./json-schema-empty";
export * from "./priority-queue";
export * from "./state.svelte";

export type NoUndefined<T> = T extends undefined ? never : T;

export enum LogLevel {
    Verbose,
    Debug,
    Info,
    Success, // behaves like info log level (but toasts have a 'success' type)
    Warning,
    Error,
    Fatal // behaves like 'error' (but ideally there should be a modal for a GH issue flow and such)
}

export function pickRandom<T>(arr: T[]) {
    return arr[Math.floor(Math.random() * arr.length)];
}

// on linux, tauri uses libwebkit2gtk, which is just kinda generally weird and offputting
export function isWebkitGtk() {
    return navigator.platform.includes("Linux") && navigator.vendor.includes("Apple");
}

export const scrollNumInput: Attachment<HTMLInputElement> = (el) => {
    if (el.type !== "number" && el.type !== "range") {
        const err = "scrollNumInput should only be attached to inputs of type 'number' or 'range'";
        console.error(el, '\n', err);
        toast.error(err);
        el.style.border = "1px red dotted";
        return;
    }
    // browser vendors are so funny
    // on chromium you have to "opt in" with a 'wheel' listener
    // (awp you should just do the scrolling yourself inside the listener - obviating the browser implementation)
    // what a big brain big man big beefy brain man move
    // (also on cr it only scrolls when focused to prevent "randomly" hijacking page scroll - we don't care, our page doesn't scroll)
    //if (!isWebkitGtk()) return on(el, "wheel", () => {});

    const listener = (evt: WheelEvent) => {
        const target = evt.target as HTMLInputElement;
        // increment/decrement on scroll
        if (target.disabled) return;
        if (evt.deltaY === 0) return;
        evt.preventDefault(); // in case the browser has its own input scroll
        evt.deltaY < 0 ? target.stepUp() : target.stepDown();
        // Same events as the spin buttons.
        target.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        target.dispatchEvent(new Event("change", { bubbles: true }));
    };
    return on(el, "wheel", listener); // ignore chromium asking for { passive: true }, it's a trap (can't preventDefault)
};

export function preventDefault<T, E extends Event, F extends (evt: E, ...args: any[]) => T>(func: F) {
    const f = (evt: E, ...args: any[]) => {
        evt.preventDefault();
        return func(evt, ...args);
    };
    return f as F;
}

export function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

export function shortId() {
    return Math.random().toString(36).substring(2);
}

export function parseError<E extends Error>(e: E): E;
export function parseError(e: unknown): Error;
export function parseError(e: unknown): Error {
    if (e instanceof Error) return e;
    const stringed = e?.toString?.();
    if (stringed && !stringed.startsWith("[object")) {
        return new Error(stringed);
    }
    return new Error(JSON.stringify(e));
}

export function jsonParse(s: string): Result<any, Error> {
    try {
        return ok(JSON.parse(s));
    } catch (e: unknown) {
        return err(parseError(e));
    }
}

export function safeInvoke<TRet = void>(cmd: string, args?: InvokeArgs, options?: InvokeOptions): ResultAsync<TRet, string> {
    return isTauri()
        ? ResultAsync.fromPromise(invoke(cmd, args, options), (s) => s as string)
        : errAsync("Tauri not available");
}

export function readClipboard(): ResultAsync<string, string> {
    const readFromBrowser = () =>
        ResultAsync.fromPromise(
            navigator.clipboard.readText(),
            (e) => parseError(e).message || "Could not read clipboard",
        );

    if (!isTauri()) return readFromBrowser();

    return safeInvoke<string | null>("read_clipboard").andThen((text) =>
        text === null ? readFromBrowser() : ok(text),
    );
}

export function writeClipboard(text: string): ResultAsync<void, string> {
    return ResultAsync.fromPromise(
        navigator.clipboard.writeText(text),
        (e) => parseError(e).message || "Could not copy to clipboard",
    );
}

declare module "neverthrow" {
    interface ResultAsync<T, E> {
        finally(fn: () => void): ResultAsync<T, E>;
    }
    namespace Result {
        function flip<T, E>(): Result<E, T>;
    }
    interface Ok<T, E> {
        flip(): Err<E, T>;
    }
    interface Err<T, E> {
        flip(): Ok<E, T>;
    }
}
ResultAsync.prototype.finally = function <T, E>(fn: () => void): ResultAsync<T, E> {
    return this.andTee(fn).orTee(fn);
};
Ok.prototype.flip = function <T, E>(): Err<E, T> {
    return err(this.value);
}
Err.prototype.flip = function <T, E>(): Ok<E, T> {
    return ok(this.error);
}

export const horizontalScroll: Attachment<HTMLElement> = (el) => {
    return on(el, "wheel", (evt: WheelEvent) => {
        evt.preventDefault();
        el.scrollLeft += evt.deltaY;
    });
};

/**
 * Format a number to at least the precision of the step.
 *
 * Examples:
 * - `(0.5, 0.01)` -> `"0.50"`
 * - `(1234, 10)` -> `"1234"`
 * - `(1234, 0.00001)` -> `"1234.00000"`
 * - `(1234.000001, 10)` -> `"1234.000001"`
 * - `(-567, 10)` -> `"-567"`
 * - `(-567, 0.01)` -> `"-567.00"`
 */
export function toStepPrecision(value: number, step: number): string {
    if (!Number.isFinite(value) || !(step > 0 && step < 1)) {
        return String(value);
    }

    const stepFractionDigits = clamp(Math.ceil(-Math.log10(Math.abs(step))), 0, 20);
    if (stepFractionDigits === 0) return value.toString();

    const valDigits = value === 0 ? 0 : -Math.floor(Math.log10(Math.abs(value)));
    if (valDigits > stepFractionDigits) return value.toString(); // already more precise than required

    return value.toFixed(stepFractionDigits);
}

export type Awaitable<T = void> = T | Promise<T>;

export async function listenSub<T>(evt: string, fn: EventCallback<T>, subscriptions: UnlistenFn[]): Promise<UnlistenFn> {
    const unsub = await listen(evt, fn);
    subscriptions.push(unsub);
    return unsub;
}

export function tooltip(text: string): Attachment<HTMLElement> {
    return (el) => {
        el.setAttribute("title", text);
        el.setAttribute("aria-label", text);
    }
}

// @ts-expect-error
export const APP_VERSION: string = __APP_VERSION__;

export function clearLocalStorage() {
    const warning = "Proceeding will DELETE your saved preferences, resetting the app.\n\nThere will be no going back.";
    if (!confirm(warning)) return;

    localStorage.clear();
    location.reload();
}

declare global {
    interface String {
        reverse(): string;
    }
}
String.prototype.reverse = function() {
    return [...this].reverse().join("")
};

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            return reject(new Error("Aborted"));
        }

        const timeout = setTimeout(resolve, ms);

        signal?.addEventListener('abort', () => {
            clearTimeout(timeout);
            reject(new Error("Aborted"));
        }, { once: true });
    });
}

/**
 * Convert callback-based event streams into async generators.
 *
 * The `setup` callback receives `next` and `done` functions which you use to register your event handlers.
 * Call `next(value)` to push values into the stream. Call `done()` to signal termination.
 *
 * ```ts
 * const stream = createListener<string>((next, done) => {
 *     socket.onmessage = (e) => next(e.data);
 *     socket.onclose = () => done();
 * });
 * for await (const msg of stream) {
 *     console.log(msg);
 * }
 * ```
 *
 * Values are buffered if the generator isn't currently awaiting (e.g. in reentrant calls).
 * After `done()` is called, further `next()` calls are ignored.
 */
export async function* createListener<T>(setup: (next: (value: T) => void, done: () => void) => void): AsyncGenerator<T> {
    const DONE = Symbol("done");
    type QueueValue = T | typeof DONE;
    type Resolve = (value: QueueValue) => void;

    let queue: QueueValue[] | null = [];
    let resolve: Resolve | null = null;

    const tryResolve = () => {
        if (!resolve || !queue?.length) return;

        const value = queue.shift()!;
        // reentry (just in case)
        const r = resolve;
        resolve = null;
        r(value);
    };

    setup(
        (value) => { queue?.push(value) && tryResolve(); },
        () => { queue?.push(DONE) && tryResolve(); }
    );

    while (true) {
        const value: QueueValue = queue.length
            ? queue.shift()!
            : await new Promise<QueueValue>((r) => resolve = r);

        if (value === DONE) break;
        yield value;
    }
    queue = null!;
}

// you're telling me not a single programmer in the history of programming ever needed this
export function localeTimeWithMs(d: Dayjs): string {
    const time = d.format('LTS');
    const ms = d.format('SSS');

    return time.endsWith('M') ? // 12-hour
        time.replace(/(\s*[AP]M)$/i, `.${ms}$1`)
        : `${time}.${ms}`;
}

export type Fn = () => void;
export type DebouncedFn = Fn & { cancel: Fn; now: Fn };
export function debounced(func: () => void, delayMs: number | (() => number)): DebouncedFn {
    let timeout: ReturnType<typeof setTimeout> | null = null;
    function f() {
        f.cancel();
        const delay = typeof delayMs === "function" ? delayMs() : delayMs;
        timeout = setTimeout(() => {
            timeout = null;
            func();
        }, delay);
    };
    f.cancel = () => {
        if (timeout === null) return;
        clearTimeout(timeout);
        timeout = null;
    };
    f.now = () => {
        f.cancel();
        func();
    };
    return f;
}

export function isApril1st() {
    if (dev) return true;
    const today = new Date();
    // month 0-indexed, day 1-indexed. make it make sense
    return today.getMonth() === 3 && today.getDate() === 1;
}

export type Await<T> = T extends Promise<infer R> ? R : T;
