/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { KiroSessionManager } from './agent.js';
import { MessageSchema } from './schema.js';
import { atomicWriteFileSync, matDataPath } from ':mat/common';
import { z } from 'zod';
import fs from 'fs';
import path from 'path';

export const SESSION_PATH = matDataPath('chat', 'sessions');

const namingSessionManager = new KiroSessionManager();

export function readMessages(
  sessionId: string,
): z.infer<typeof MessageSchema>[] {
  const messagesPath = path.join(SESSION_PATH, sessionId, 'messages.json');
  if (!fs.existsSync(messagesPath)) {
    return [];
  }
  try {
    return JSON.parse(fs.readFileSync(messagesPath, 'utf-8'));
  } catch {
    return [];
  }
}

export function appendMessages(
  sessionId: string,
  ...newMessages: z.infer<typeof MessageSchema>[]
): void {
  const sessionDir = path.join(SESSION_PATH, sessionId);
  if (!fs.existsSync(sessionDir)) {
    fs.mkdirSync(sessionDir, { recursive: true });
  }
  const existing = readMessages(sessionId);
  existing.push(...newMessages);
  atomicWriteFileSync(
    path.join(sessionDir, 'messages.json'),
    JSON.stringify(existing, null, 2),
  );
}

export function hasTitle(sessionId: string): boolean {
  const metadataPath = path.join(SESSION_PATH, sessionId, 'metadata.json');
  if (!fs.existsSync(metadataPath)) return false;
  try {
    const data = JSON.parse(fs.readFileSync(metadataPath, 'utf-8'));
    return !!data.title;
  } catch {
    return false;
  }
}

/**
 * Generate a session title using an isolated one-shot kiro-cli session.
 * Uses a separate KiroSessionManager with an "internal-" prefixed session ID
 * so it doesn't interfere with the chat session.
 * Runs asynchronously (fire-and-forget).
 */
export function nameSession(sessionId: string, firstMessage: string): void {
  const namingSessionId = `internal-naming-${sessionId}`;
  const namingPrompt = `Create a 1-3 word title for a chat that starts with this message. Output ONLY the title, nothing else: "${firstMessage}"`;

  namingSessionManager
    .invoke(namingPrompt, namingSessionId)
    .then((response) => {
      let title = response.trim();
      title = title.replace(/^["']|["']$/g, '');
      if (title.length > 50) {
        title = title.slice(0, 50);
      }

      if (title) {
        console.log(`Named session ${sessionId}: "${title}"`);
        const sessionDir = path.join(SESSION_PATH, sessionId);
        if (!fs.existsSync(sessionDir)) {
          fs.mkdirSync(sessionDir, { recursive: true });
        }
        const metadataPath = path.join(sessionDir, 'metadata.json');
        const existing = fs.existsSync(metadataPath)
          ? JSON.parse(fs.readFileSync(metadataPath, 'utf-8'))
          : {};
        atomicWriteFileSync(
          metadataPath,
          JSON.stringify({ ...existing, title }, null, 2),
        );
      }
    })
    .catch((error) => {
      console.error(`Error naming session ${sessionId}:`, error);
    });
}

export interface SessionInfo {
  sessionId: string;
  createdAt: string;
  updatedAt: string;
  title?: string;
}

export function listSessionDirs(): SessionInfo[] {
  if (!fs.existsSync(SESSION_PATH)) {
    return [];
  }

  return fs
    .readdirSync(SESSION_PATH, { withFileTypes: true, recursive: false })
    .filter((dir) => dir.isDirectory() && !dir.name.startsWith('internal-'))
    .map((dir) => {
      try {
        const dirPath = path.join(SESSION_PATH, dir.name);
        const dirStat = fs.statSync(dirPath);

        const sessionJsonPath = path.join(dirPath, 'session.json');
        const sessionData = fs.existsSync(sessionJsonPath)
          ? JSON.parse(fs.readFileSync(sessionJsonPath, 'utf-8'))
          : null;

        const metadataPath = path.join(dirPath, 'metadata.json');
        const metadataData = fs.existsSync(metadataPath)
          ? JSON.parse(fs.readFileSync(metadataPath, 'utf-8'))
          : {};

        return {
          sessionId: sessionData?.session_id ?? dir.name,
          createdAt: new Date(
            sessionData?.created_at ?? dirStat.birthtime,
          ).toISOString(),
          updatedAt: new Date(
            sessionData?.updated_at ?? dirStat.mtime,
          ).toISOString(),
          title: metadataData.title,
        };
      } catch {
        return null;
      }
    })
    .filter((s): s is NonNullable<typeof s> => s !== null)
    .sort(
      (a, b) =>
        new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
    );
}
