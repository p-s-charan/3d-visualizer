import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  // The dev badge sits over the figure toolbar on phones.
  devIndicators: false,
  // Files the server reads at run time (online hosting only ships traced files):
  // the real anatomy meshes, the built 3D viewer, its styles and the quick-start models.
  outputFileTracingIncludes: {
    "/api/**/*": [
      "./data/bp3d/catalog.json",
      "./data/bp3d/mesh/**/*",
      "./src/lib/anatomy/viewer3d.gen.js",
      "./src/lib/anatomy/iso.css",
      "./src/viewer3d/viewer.css",
      "./src/lib/anatomy/seeds3d/**/*",
    ],
  },
};

export default nextConfig;
