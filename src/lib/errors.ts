import { NextResponse } from "next/server";

// Contract (locked, D2): every non-2xx dashboard response is
//   {"error":"One human-readable sentence."}
// `error` is always a top-level string.
export function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

export function messageOf(error: unknown, fallback = "Something went wrong."): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error.trim()) return error.trim();
  return fallback;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}
