import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fc from 'fast-check';

vi.mock('../utils/dynamodb-client.js', () => ({
  docClient: { send: vi.fn() },
  TABLE_NAME: 'TestTable',
}));
vi.mock('../repositories/user-repository.js', () => ({ getUserById: vi.fn().mockResolvedValue(null) }));

import { docClient } from '../utils/dynamodb-client.js';
import { generateDraftSuggestions, type DraftModelProvider } from './draft-suggestion-service.js';

/**
 * Feature: auto-draft-suggestions, Property 1: generation never creates Corrections
 */
describe('Feature: auto-draft-suggestions, Property 1: drafts are not Corrections', () => {
  beforeEach(() => {
    vi.mocked(docClient.send).mockReset();
  });

  /**
   * **Validates: design.md §2 (drafts are not Corrections), §6**
   * For any segments and any model output, every DynamoDB write touches only
   * SEGMENT# items or the DRAFTJOB record, never CORRECTION# items or puts.
   */
  it('only updates SEGMENT# items and DRAFTJOB', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.string({ minLength: 0, maxLength: 40 }), { maxLength: 70 }),
        fc.array(fc.string({ maxLength: 60 }), { maxLength: 70 }),
        async (texts, outputs) => {
          const items = texts.map((text, i) => ({
            PK: 'SESSION#s',
            SK: `SEGMENT#${String(i).padStart(5, '0')}#id${i}`,
            segmentId: `id${i}`,
            startTime: i,
            originalText: text,
          }));
          vi.mocked(docClient.send).mockReset();
          vi.mocked(docClient.send).mockImplementation((async (command: { constructor: { name: string }; input: Record<string, any> }) => {
            const name = command.constructor.name;
            if (name === 'QueryCommand') return { Items: items };
            return {};
          }) as never);
          const provider: DraftModelProvider = {
            generate: async () =>
              JSON.stringify(items.map((item, i) => ({ id: item.segmentId, text: outputs[i] ?? 'x' }))),
          };

          await generateDraftSuggestions({ sessionId: 's', startedBy: 'u', provider });

          for (const [command] of vi.mocked(docClient.send).mock.calls) {
            const { name } = (command as { constructor: { name: string } }).constructor;
            expect(['QueryCommand', 'UpdateCommand']).toContain(name);
            if (name === 'UpdateCommand') {
              const key = (command as { input: { Key: { PK: string; SK: string } } }).input.Key;
              expect(key.PK).toBe('SESSION#s');
              expect(key.SK.startsWith('SEGMENT#') || key.SK === 'DRAFTJOB').toBe(true);
            }
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});
