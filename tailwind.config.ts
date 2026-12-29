import type { Config } from "tailwindcss";
const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: { extend: { colors: { ink: "#080b12", panel: "#101622", line: "#202a39", muted: "#8290a5", accent: "#8b7cff" }, boxShadow: { glow: "0 0 60px rgba(139,124,255,.16)" } } },
  plugins: []
};
export default config;