import assert from 'assert';
import { BUILTIN_FUNCTIONS } from '../src/symbolTable';
import { BUILTIN_DOCS } from '../src/builtins';

describe('builtins coverage', () => {
    it('every BUILTIN_FUNCTIONS entry has a doc', () => {
        const missing: string[] = [];
        for (const name of BUILTIN_FUNCTIONS) {
            if (!Object.prototype.hasOwnProperty.call(BUILTIN_DOCS, name)) {
                missing.push(name);
            }
        }
        assert.deepStrictEqual(missing, [], `missing docs for: ${missing.join(', ')}`);
    });

    it('every doc is a non-empty string', () => {
        for (const [name, doc] of Object.entries(BUILTIN_DOCS)) {
            assert.ok(typeof doc === 'string' && doc.trim().length > 0, `empty doc for ${name}`);
        }
    });
});
