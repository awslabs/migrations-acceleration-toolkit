/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Resolves a task's display label from an engine-supplied i18n key.
 *
 * Task labels come from the BPMN `name` attribute, which is authored in English
 * and rendered verbatim — so a user who had switched the UI to Japanese still
 * read English task names on the board and in task headers. The shell cannot
 * translate them itself: the strings belong to whichever engine supplied the
 * workflow, and the shell's translation files have no business carrying an
 * engine's vocabulary.
 *
 * The seam is that an engine's pilet already registers its own namespace into
 * this same i18n instance (see the database engine's `initPiletI18n`). So a BPMN
 * element can name a key — `mat:labelKey="engine-database:executionTask.tasks.
 * ua1DbaQuiesce.header"` — and the shell resolves it generically, knowing only
 * the convention and never the vocabulary.
 *
 * Falls back to the raw `name` whenever the key is absent (BPMN authored without
 * one) or unresolved (the pilet has not loaded yet, or the locale bundle is
 * still in flight). Rendering the untranslated key would be worse than an
 * English label.
 */
import { useTranslation } from 'react-i18next';

/** The two fields any labelled BPMN-derived object carries. */
export interface LabelledTask {
  name: string;
  labelKey?: string;
}

export function useTaskLabel(): (task: LabelledTask) => string {
  // No namespace bound here: the keys are namespace-qualified by the engine, and
  // i18next resolves `ns:key.path` itself.
  const { t, i18n } = useTranslation();

  return (task: LabelledTask) => {
    if (!task.labelKey) return task.name;
    // `exists` rather than a defaultValue so a key that has not loaded yet falls
    // back to the English name instead of flashing the key text.
    if (!i18n.exists(task.labelKey)) return task.name;
    return t(task.labelKey);
  };
}
