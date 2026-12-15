// The whole UI is server-rendered with native form posts — there is no
// client-side interactivity to hydrate (no $state/handlers anywhere in
// src). Disabling CSR app-wide ships zero JS: no Svelte/SvelteKit runtime
// download, parse or hydration long-tasks on any page, which is what
// Lighthouse/pulse measure. Navigation is full-page loads of ~5 KB gz
// HTML; forms, actions and redirects all work without JS by design.
export const csr = false;
