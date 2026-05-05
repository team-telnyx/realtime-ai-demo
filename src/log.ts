function ts(): string {
  return new Date().toISOString().slice(11, 23);
}

export function log(scope: string, msg: string, extra?: unknown): void {
  if (extra !== undefined) {
    console.log(`[${ts()}] ${scope} ${msg}`, extra);
  } else {
    console.log(`[${ts()}] ${scope} ${msg}`);
  }
}

export function warn(scope: string, msg: string, extra?: unknown): void {
  if (extra !== undefined) {
    console.warn(`[${ts()}] ${scope} WARN ${msg}`, extra);
  } else {
    console.warn(`[${ts()}] ${scope} WARN ${msg}`);
  }
}

export function err(scope: string, msg: string, extra?: unknown): void {
  if (extra !== undefined) {
    console.error(`[${ts()}] ${scope} ERROR ${msg}`, extra);
  } else {
    console.error(`[${ts()}] ${scope} ERROR ${msg}`);
  }
}
