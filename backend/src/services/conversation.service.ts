import { and, asc, desc, eq } from 'drizzle-orm';
import { db, schema } from '../db/client.js';
import { AppError } from '../lib/errors.js';
import { newId } from '../lib/ids.js';
import type { GenieState } from '../agent/confirmGate.js';

export type MessageRow = typeof schema.conversationMessages.$inferSelect;

export async function createConversation(userId: string, title = 'New conversation') {
  const id = newId('conv');
  const now = Date.now();
  await db.insert(schema.conversations).values({ id, userId, title: title.slice(0, 80), createdAt: now, updatedAt: now });
  return { id, title, created_at: new Date(now).toISOString(), updated_at: new Date(now).toISOString() };
}

export async function listConversations(userId: string) {
  const rows = await db
    .select({ id: schema.conversations.id, title: schema.conversations.title, createdAt: schema.conversations.createdAt, updatedAt: schema.conversations.updatedAt })
    .from(schema.conversations)
    .where(eq(schema.conversations.userId, userId))
    .orderBy(desc(schema.conversations.updatedAt))
    .limit(50)
    .all();
  return rows.map((r) => ({ id: r.id, title: r.title, created_at: new Date(r.createdAt).toISOString(), updated_at: new Date(r.updatedAt).toISOString() }));
}

/** Ownership-checked load. Another user's conversation is indistinguishable from a missing one. */
export async function loadConversation(userId: string, id: string) {
  const conv = await db.select().from(schema.conversations).where(and(eq(schema.conversations.id, id), eq(schema.conversations.userId, userId))).get();
  if (!conv) throw new AppError('NOT_FOUND', 'Conversation not found.');
  const messages = await db.select().from(schema.conversationMessages).where(eq(schema.conversationMessages.conversationId, id)).orderBy(asc(schema.conversationMessages.createdAt), asc(schema.conversationMessages.id)).all();
  let state: GenieState = {};
  try {
    state = JSON.parse(conv.stateJson) as GenieState;
  } catch {
    state = {};
  }
  return { conv, messages, state };
}

export function messageJson(m: MessageRow) {
  const parse = (s: string | null) => {
    if (!s) return null;
    try {
      return JSON.parse(s) as unknown;
    } catch {
      return null;
    }
  };
  return {
    id: m.id,
    role: m.role,
    content: m.content,
    tool_trace: parse(m.toolTraceJson) ?? [],
    preview: parse(m.previewJson),
    created_at: new Date(m.createdAt).toISOString(),
  };
}

export async function appendMessage(
  conversationId: string,
  msg: { role: 'user' | 'assistant'; content: string; modelMessages?: unknown; toolTrace?: unknown; preview?: unknown },
  createdAt = Date.now(),
): Promise<MessageRow> {
  const row = {
    id: newId('msg'),
    conversationId,
    role: msg.role,
    content: msg.content,
    modelMessagesJson: msg.modelMessages !== undefined ? JSON.stringify(msg.modelMessages) : null,
    toolTraceJson: msg.toolTrace !== undefined ? JSON.stringify(msg.toolTrace) : null,
    previewJson: msg.preview !== undefined && msg.preview !== null ? JSON.stringify(msg.preview) : null,
    createdAt,
  };
  await db.insert(schema.conversationMessages).values(row);
  return row;
}

export async function saveState(userId: string, id: string, state: GenieState, title?: string) {
  await db
    .update(schema.conversations)
    .set({ stateJson: JSON.stringify(state), updatedAt: Date.now(), ...(title ? { title: title.slice(0, 80) } : {}) })
    .where(and(eq(schema.conversations.id, id), eq(schema.conversations.userId, userId)));
}

export async function deleteConversation(userId: string, id: string) {
  const res = await db.delete(schema.conversations).where(and(eq(schema.conversations.id, id), eq(schema.conversations.userId, userId)));
  if (res.rowsAffected !== 1) throw new AppError('NOT_FOUND', 'Conversation not found.');
}
