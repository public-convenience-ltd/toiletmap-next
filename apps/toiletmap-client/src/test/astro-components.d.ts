// `tsc` can't read .astro files (`astro check` can). This types the .astro components that
// *.astro.test.ts files import and render with Astro's container API.
declare module "*.astro" {
  const Component: import("astro/runtime/server/index.js").AstroComponentFactory;
  export default Component;
}
