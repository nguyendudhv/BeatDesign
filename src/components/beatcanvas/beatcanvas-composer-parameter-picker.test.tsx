import assert from 'node:assert/strict';
import test from 'node:test';

import { renderToStaticMarkup } from 'react-dom/server';

import type { CanvasGenerationCard } from '@/core/beatcanvas/canvas-types';

import {
  BeatCanvasComposerParameterPicker,
  commitComposerParameterSelection,
} from './beatcanvas-composer-parameter-picker';
import type { CanvasLabels } from './beatcanvas-front-layer-context';

test('parameter selection applies the value and closes the picker', () => {
  const events: Array<string | boolean> = [];

  commitComposerParameterSelection({
    applyChange: () => events.push('changed'),
    onOpenChange: (nextOpen) => events.push(nextOpen),
  });

  assert.deepEqual(events, ['changed', false]);
});

const noop = () => {};

const renderPicker = (soundOptions: boolean[], sound?: boolean) =>
  renderToStaticMarkup(
    <BeatCanvasComposerParameterPicker
      activeDraftCard={
        { id: 'draft-1', type: 'video' } as unknown as CanvasGenerationCard
      }
      isDraftBusy={false}
      isOpen
      labels={
        {
          soundLabel: 'Sound',
          tokenSoundOnLabel: 'Sound on',
          tokenSoundOffLabel: 'Sound off',
        } as CanvasLabels
      }
      onDraftAspectRatioChange={noop}
      onDraftBackgroundSourceChange={noop}
      onDraftCharacterOrientationChange={noop}
      onDraftDurationChange={noop}
      onDraftLanguageChange={noop}
      onDraftModeChange={noop}
      onDraftOutputQualityChange={noop}
      onDraftQualityChange={noop}
      onDraftSoundChange={noop}
      onDraftVariantChange={noop}
      onOpenChange={noop}
      parameterSummaryLabel=""
      selectedAspectRatioOptions={[]}
      selectedBackgroundSourceOptions={[]}
      selectedCharacterOrientationOptions={['video']}
      selectedDurationOptions={[]}
      selectedLanguageOptions={[]}
      selectedModeOptions={[]}
      selectedOutputQualities={[]}
      selectedQualityOptions={[]}
      selectedSound={sound}
      selectedSoundOptions={soundOptions}
      selectedVariantOptions={[]}
      visibleParameterSummaryTokens={[]}
    />
  );

test('the sound choice marks the current value', () => {
  const html = renderPicker([true, false], false);

  assert.match(html, /aria-pressed="false"[^>]*>Sound on</);
  assert.match(html, /aria-pressed="true"[^>]*>Sound off</);
});

test('no sound choice is shown when the model leaves only one', () => {
  for (const options of [[], [false]]) {
    assert.doesNotMatch(renderPicker(options, false), /Sound/);
  }
});
