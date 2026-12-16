import React, { useId } from 'react';

import type { ChatController, HarnessModel } from '../core/ChatController.js';
import { t } from '../i18n.js';
import { reactive, useWatched } from '../reactivity.js';
import { InfoTip } from '../widgets/InfoTip.js';
import { Toggle } from '../widgets/Toggle.js';
import { getEffortLabel } from './ModelPicker.js';
import { SettingRow, SettingSelect } from './SettingControls.js';

/** Props for `ModelSettings`. */
export interface ModelSettingsProps {
    controller: ChatController;
    harnessId: string;
}

/** Settings of the models of a harness: the one it starts with (`ChatController.setDefaultModel`),
 *  which ones `ModelPicker` shows, and the default effort level of each
 *  (`ChatController.setDefaultEffort`). */
export const ModelSettings = reactive(function ModelSettings(p: ModelSettingsProps) {
    const controller = useWatched(p.controller);
    const models = controller.models.filter(model => model.harnessId === p.harnessId);
    const defaultModel = controller.getDefaultModel(p.harnessId) ?? '';
    const defaultChoices = models.filter(model => model.id === defaultModel
        || controller.isModelShown(p.harnessId, model.id));
    return models.length === 0 ? null : (
        <>
            {models.length > 1 && (
                <SettingSelect label={t('Default model')} value={defaultModel}
                    info={t('The model that this harness starts with, e.g. when you choose it in the model picker.')}
                    options={defaultChoices.map(model => ({ value: model.id, label: model.name ?? model.id }))}
                    onChange={model => controller.setDefaultModel(p.harnessId, model)} />
            )}
            <h3 className="arc-settings-subtitle">
                {t('Models to show')}
                <InfoTip>
                    {t('The model picker offers the models turned on here. A conversation starts with its '
                        + "model's default effort level, and so does switching models.")}
                </InfoTip>
            </h3>
            {models.map(model => <ModelSettingRow key={model.id} controller={controller} model={model} />)}
        </>
    );
});

const ModelSettingRow = reactive(function ModelSettingRow(p: { controller: ChatController; model: HarnessModel }) {
    const controller = useWatched(p.controller);
    const id = useId();
    const { harnessId, id: model, defaultEffort } = p.model;
    const name = p.model.name ?? model;
    const shown = controller.isModelShown(harnessId, model);
    const efforts = controller.getEfforts(harnessId, model);
    const choices = defaultEffort ? efforts : [...efforts, undefined];
    return (
        <SettingRow label={name} controlId={id}>
            {shown && efforts.length > 0 && (
                <select className="arc-select" aria-label={t('Default effort of {model}', { model: name })}
                    value={controller.getDefaultEffort(harnessId, model) ?? ''}
                    onChange={e => controller.setDefaultEffort(harnessId, model,
                        efforts.find(effort => effort === e.target.value))}>
                    {choices.map(effort => (
                        <option key={effort ?? ''} value={effort ?? ''}>{getEffortLabel(effort)}</option>
                    ))}
                </select>
            )}
            <Toggle id={id} checked={shown} onChange={checked => controller.setModelShown(harnessId, model, checked)} />
        </SettingRow>
    );
});
