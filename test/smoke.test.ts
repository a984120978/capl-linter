import assert from 'assert';

describe('smoke', () => {
    it('mocha + ts-node are wired', () => {
        assert.strictEqual(1 + 1, 2);
    });
});
