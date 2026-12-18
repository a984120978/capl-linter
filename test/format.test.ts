import assert from 'assert';
import { formatHoverBody } from '../src/providers/format';
import { RawHover } from '../src/symbolIndex';

describe('formatHoverBody', () => {
    it('formats a user function hover', () => {
        const h: RawHover = { name: 'getVehicleSpeed', kind: 'function',
            signature: 'getVehicleSpeed() : long', location: 'types.cin:13', isBuiltin: false };
        const body = formatHoverBody(h);
        assert.ok(body.includes('getVehicleSpeed() : long'));
        assert.ok(body.includes('types.cin:13'));
        assert.ok(body.includes('function'));
    });

    it('formats a built-in hover with description', () => {
        const h: RawHover = { name: 'write', kind: 'built-in', signature: 'write(...)',
            description: 'Write formatted text to the Write window.', isBuiltin: true };
        const body = formatHoverBody(h);
        assert.ok(body.includes('built-in'));
        assert.ok(body.includes('Write formatted text'));
    });

    it('formats without location when absent', () => {
        const h: RawHover = { name: 'x', kind: 'built-in', isBuiltin: true, description: 'd' };
        const body = formatHoverBody(h);
        assert.ok(!body.includes('at '));
    });
});
