import assert from 'node:assert/strict';
import test from 'node:test';
import { latestActivityAt, newestActivityFirst, compactConversationId, conversationToRestore } from '../src/echomindNavigation.ts';
import type { ConversationSummary } from '../src/types.ts';

const saved: ConversationSummary = {
  conversation_id: 'saved', project_id: 'project', cluster: 'east', title: null,
  status: 'idle', through_seq: 0, updated_at: '2026-11-09T00:00:00Z',
};
const latest = { ...saved, conversation_id: 'latest', updated_at: '2026-11-10T00:00:00Z' };

test('restores the saved conversation with its project and cluster', () => {
  assert.equal(conversationToRestore([latest, saved], 'saved'), saved);
});

test('falls back to the most recently active visible conversation', () => {
  assert.equal(conversationToRestore([saved, latest], 'deleted'), latest);
  assert.equal(conversationToRestore([saved, latest], null), latest);
  assert.equal(conversationToRestore([], null), undefined);
});

test('navigation sorts by latest activity, falling back to creation for older records', () => {
  const active = { created_at: '2026-11-08T23:00:00Z', updated_at: '2026-11-09T21:00:00-05:00' };
  const newerCreation = { created_at: '2026-11-10T01:00:00Z', updated_at: 'invalid' };
  const unknown = { created_at: null, updated_at: null };
  assert.deepEqual([unknown, newerCreation, active].sort(newestActivityFirst), [active, newerCreation, unknown]);
  assert.equal(latestActivityAt(active.updated_at, newerCreation.created_at), active.updated_at);
});

test('conversation rows show both ends of a long ID and preserve short IDs', () => {
  assert.equal(compactConversationId('a9939c7304c448d2abf343e4e326ad2e'), 'a9939c73…326ad2e');
  assert.equal(compactConversationId('0123456789abcdef'), '0123456789abcdef');
});
