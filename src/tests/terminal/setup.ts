// Puts the terminal head's widgets in the Hydra registries (`e`, `c`, `m`), which ARC's components
// render through.
import { initUi } from '@loyc/hydra/react';
import { tuiHead } from '@loyc/hydra-tui';

initUi({ heads: tuiHead });
