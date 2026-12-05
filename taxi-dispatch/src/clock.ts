// The time, in one place, so tests can set it.
let source: () => number = () => Date.now();
export const now = () => source();
export const setClock = (fn: (() => number) | null) => void (source = fn ?? (() => Date.now()));
