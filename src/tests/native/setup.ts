// Puts the React Native head's widgets in the Hydra registries (`e`, `c`, `m`), which ARC's
// components render through. These tests run with react-native-web in jsdom (see
// vitest.config.ts), as @loyc/hydra-native's own tests do.
import { initUi } from '@loyc/hydra/react';
import { nativeHead } from '@loyc/hydra-native';

initUi({ heads: nativeHead });
