// Puts the HTML head's widgets in the Hydra registries, which ARC's components render through
// (as main.tsx does for the page).
import { initUi } from '@loyc/hydra/react';
import { htmlHead } from '@loyc/hydra-html';

initUi({ heads: htmlHead });
