// The current time. Tests replace it to check date rules.
let source = () => new Date();
export const now = () => source();
export function setClock(fn: () => Date): void {
  source = fn;
}
