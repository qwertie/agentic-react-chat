// Puts the React Native head's widgets in the @holders registries (`e`, `c`, `m`), which ARC's
// components render through. These tests run with react-native-web in jsdom (see
// vitest.config.ts), as @holders/native's own tests do.
import { initUi } from '@holders/core/react';
import { nativeHead } from '@holders/native';

initUi({ heads: nativeHead });
