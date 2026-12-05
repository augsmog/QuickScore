/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: "class",
  content: [
    "./app/**/*.{js,jsx,ts,tsx}",
    "./src/**/*.{js,jsx,ts,tsx}",
  ],
  presets: [require("nativewind/preset")],
  theme: {
    extend: {
      colors: {
        bg: "#FAF4E8",
        card: "#FDF8EF",
        "card-hover": "#FAF4E8",
        accent: "#175C3A",
        "accent-dim": "#175C3A",
        warn: "#785026",
        danger: "#763F49",
        gold: "#8A6A00",
        silver: "#62665F",
        bronze: "#88552A",
        "text-primary": "#22392E",
        "text-dim": "#536155",
        border: "#CDC7B8",
        "input-bg": "#FDF8EF",
        purple: "#70408D",
        blue: "#245C98",
      },
    },
  },
  plugins: [],
};
