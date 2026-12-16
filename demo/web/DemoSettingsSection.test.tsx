// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { DEFAULT_SETTINGS } from '../shared/api.js';
import { DemoSettingsSection } from './DemoSettingsSection.js';

afterEach(cleanup);

it('Regression_2026_12_1: saves text still focused when the page closes', () => {
    const onExit = vi.fn();
    render(<DemoSettingsSection settings={{ ...DEFAULT_SETTINGS, apiKind: 'openai' }} onExit={onExit} />);
    const model = screen.getByLabelText('Model', { exact: false });
    model.focus();
    fireEvent.change(model, { target: { value: 'local-model' } });

    act(() => window.dispatchEvent(new Event('pagehide')));

    expect(onExit).toHaveBeenCalledWith(expect.objectContaining({ apiModel: 'local-model' }));
});
