import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: "class",
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        // Ring theme: calm green primary, orange kept as a small accent
        brand: {
          50: "#EEF5F0",
          100: "#D9E8DE",
          200: "#B5D2BF",
          300: "#86B397",
          400: "#559070",
          500: "#2F6B4F", // Primary green
          600: "#265A42",
          700: "#1F4A36",
          800: "#193B2B",
          900: "#122C20",
          accent: "#C2410C", // Orange accent (labels, callouts)
          primary: "#2F6B4F",
        },
        navy: {
          900: "#1F2A24",
          800: "#2B3A32",
          700: "#3B4C42",
        },
        surface: {
          bg: "#F5F1E8",
          card: "#FFFBF2",
          border: "#E4DCC8",
          subtle: "#EDE7D8",
        },
      },
      fontFamily: {
        display: ["var(--font-fraunces)", "Georgia", "serif"],
      },
      borderRadius: {
        xl: "12px",
        "2xl": "16px",
        "3xl": "20px",
      },
      boxShadow: {
        card: "0 1px 2px rgba(31, 42, 36, 0.04)",
        "card-hover": "0 2px 8px rgba(31, 42, 36, 0.06)",
        glow: "0 4px 14px 0 rgba(47, 107, 79, 0.30)",
      },
    },
  },
  plugins: [],
};
export default config;
