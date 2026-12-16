import React, { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';

import type { ChatController } from '../core/ChatController.js';
import { t } from '../i18n.js';
import { reactive, useWatched } from '../reactivity.js';
import type { AgentHarness, EffortLevel } from '../types.js';

/** Props for `ModelPicker`. */
export interface ModelPickerProps {
    controller: ChatController;
}

/** A button showing the model and effort level of the next prompt, which opens a popup listing the
 *  models enabled in Settings (grouped by harness) beside the effort levels of the chosen model.
 *  Choosing a model also chooses its default effort level (`ChatController.setModel`). */
export const ModelPicker = reactive(function ModelPicker(p: ModelPickerProps) {
    const controller = useWatched(p.controller);
    const [open, setOpen] = useState(false);
    const buttonRef = useRef<HTMLButtonElement>(null);
    const popupRef = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const popup = popupRef.current;
        if (popup) {
            popup.style.left = '0px';
            const bounds = popup.getBoundingClientRect();
            const shift = Math.max(8 - bounds.left, Math.min(0, window.innerWidth - bounds.right - 8));
            popup.style.left = `${shift}px`;
        }
    });
    useLayoutEffect(() => {
        if (open) {
            focusSelectedOption(popupRef.current);
        }
    }, [open]);
    const choices = listModelChoices(controller);
    const efforts = listEffortChoices(controller, controller.harness.id, controller.model);
    const currentKey = makeChoiceKey(controller.harness.id, controller.model);
    const groups = controller.harnesses
        .map(harness => ({ harness, choices: choices.filter(choice => choice.harness === harness) }))
        .filter(group => group.choices.length > 0);
    if (choices.length <= 1 && efforts.length === 0) {
        return null;
    }
    const modelLabel = choices.find(choice => choice.key === currentKey)?.label
        ?? controller.model ?? getHarnessName(controller.harness);
    const label = efforts.length > 0 ? `${modelLabel} · ${getEffortLabel(controller.effort)}` : modelLabel;

    return (
        <div className="arc-model-picker" onKeyDown={onKeyDown} onBlur={e => {
            if (!e.currentTarget.contains(e.relatedTarget)) {
                setOpen(false);
            }
        }}>
            <button ref={buttonRef} type="button" className="arc-select arc-model-picker-btn" aria-haspopup="dialog"
                aria-expanded={open} title={t('Model and effort')} onClick={() => setOpen(!open)}>
                {label} ▾
            </button>
            {open && (
                <div className="arc-model-popup" role="dialog" aria-label={t('Model and effort')}
                    ref={popupRef}>
                    {choices.length > 1 && (
                        <div className="arc-model-popup-list" role="listbox" aria-label={t('Model')}>
                            {groups.map(group => (
                                <div key={group.harness.id} role="group"
                                    aria-label={groups.length > 1 ? getHarnessName(group.harness) : undefined}>
                                    {groups.length > 1 && (
                                        <div className="arc-model-popup-group" aria-hidden="true">
                                            {getHarnessName(group.harness)}
                                        </div>
                                    )}
                                    {group.choices.map(choice => renderOption(choice.key, choice.label,
                                        choice.key === currentKey,
                                        () => controller.setModel(choice.model, choice.harness.id)))}
                                </div>
                            ))}
                        </div>
                    )}
                    {efforts.length > 0 && (
                        <div className="arc-model-popup-list" role="listbox" aria-label={t('Effort')}>
                            {efforts.map(effort => renderOption(effort ?? '', getEffortLabel(effort),
                                effort === controller.effort, () => {
                                    controller.setEffort(effort);
                                    close();
                                }))}
                        </div>
                    )}
                </div>
            )}
        </div>
    );

    function renderOption(key: string, text: string, selected: boolean, choose: () => void) {
        return (
            <div key={key} role="option" aria-selected={selected} tabIndex={selected ? 0 : -1}
                className="arc-model-popup-option" onClick={choose}>
                {text}
            </div>
        );
    }

    function close() {
        setOpen(false);
        buttonRef.current?.focus();
    }

    /** Escape closes the popup; in it, Up and Down move within a list, Left and Right move to the
     *  chosen option of the other list, and Enter or Space chooses. */
    function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
        const option = e.target instanceof HTMLElement ? e.target.closest<HTMLElement>('[role=option]') : null;
        const list = option?.closest('[role=listbox]');
        const lists = [...e.currentTarget.querySelectorAll<HTMLElement>('[role=listbox]')];
        if (e.key === 'Escape' && open) {
            close();
        } else if (option && list && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            const options = [...list.querySelectorAll<HTMLElement>('[role=option]')];
            options[options.indexOf(option) + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
        } else if (option && list && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
            const other = lists[lists.indexOf(list as HTMLElement) + (e.key === 'ArrowRight' ? 1 : -1)];
            if (other) {
                focusSelectedOption(other);
            }
        } else if (option && (e.key === 'Enter' || e.key === ' ')) {
            option.click();
        } else {
            return;
        }
        e.preventDefault();
    }
});

/** Gets the display name of an effort level (`undefined`: the model's default). */
export function getEffortLabel(effort: EffortLevel | undefined): string {
    return t(effort ? EFFORT_LABELS[effort] : 'Default');
}

/** Lists the effort levels a user can choose for a model, ending with `undefined` ("Default") if
 *  the model's default level is unknown (`ChatController.getDefaultEffort`). */
export function listEffortChoices(
    controller: ChatController,
    harnessId: string,
    model: string | undefined,
): readonly (EffortLevel | undefined)[] {
    const efforts = controller.getEfforts(harnessId, model);
    return efforts.length > 0 && !controller.getDefaultEffort(harnessId, model) ? [...efforts, undefined] : efforts;
}

/** Gets the display name of a harness. */
export function getHarnessName(harness: AgentHarness): string {
    return harness.name ?? harness.id;
}

const EFFORT_LABELS: Record<EffortLevel, string> = {
    none: 'Off',
    minimal: 'Minimal',
    low: 'Low',
    medium: 'Medium',
    high: 'High',
    xhigh: 'Extra high',
    max: 'Max',
};

interface ModelChoice {
    key: string;
    harness: AgentHarness;
    /** `undefined` for the default model of a harness that lists none. */
    model: string | undefined;
    label: string;
}

/** Lists the shown models of each harness (or the harness itself if it lists none), and the
 *  chosen model even if it is hidden. */
function listModelChoices(controller: ChatController): ModelChoice[] {
    return controller.harnesses.flatMap((harness): ModelChoice[] => {
        const listed = controller.models.filter(model => model.harnessId === harness.id);
        const choices = listed.length > 0
            ? listed.map(model => ({
                key: makeChoiceKey(harness.id, model.id), harness, model: model.id, label: model.name ?? model.id,
            }))
            : [{
                key: makeChoiceKey(harness.id, undefined), harness, model: undefined, label: getHarnessName(harness),
            }];
        return choices.filter(choice => controller.isModelShown(harness.id, choice.model)
            || (harness === controller.harness && choice.model === controller.model));
    });
}

function makeChoiceKey(harnessId: string, model: string | undefined): string {
    return `${harnessId}\n${model ?? ''}`;
}

/** Focuses the chosen option of `parent` (or its first option). */
function focusSelectedOption(parent: HTMLElement | null) {
    const option = parent?.querySelector<HTMLElement>('[role=option][aria-selected=true]')
        ?? parent?.querySelector<HTMLElement>('[role=option]');
    option?.focus();
}
