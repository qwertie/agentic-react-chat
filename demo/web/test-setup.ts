// Puts the HTML head's widgets in the @holders registries, which ARC's components render through
// (as main.tsx does for the page).
import { initUi } from '@holders/core/react';
import { htmlHead } from '@holders/html';

initUi({ heads: htmlHead });
