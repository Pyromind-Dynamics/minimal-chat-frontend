import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('Demo trash flow wires deletion preview, cleanup=storage, status polling, and retry UI', () => {
  const clientSource = readFileSync(new URL('../src/productClient.ts', import.meta.url), 'utf8');
  const dialogSource = readFileSync(new URL('../src/components/DeleteConversationDialog.tsx', import.meta.url), 'utf8');
  const chatSource = readFileSync(new URL('../src/components/ProductPlanningChat.tsx', import.meta.url), 'utf8');
  assert.match(clientSource, /\/deletion\/preview/);
  assert.match(clientSource, /\?cleanup=storage/);
  assert.match(clientSource, /\/deletion`/);
  assert.match(dialogSource, /清理中…/);
  assert.match(dialogSource, /重试清理/);
  assert.match(dialogSource, /已保留/);
  assert.match(chatSource, /deleteConversationWithStorage/);
  assert.match(chatSource, /getConversationDeletionStatus/);
});
