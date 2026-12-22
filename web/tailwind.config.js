// tailwind.config.js
import { mtConfig } from "@material-tailwind/react";
import { appColors } from "./src/styles/colors.ts";
import { TOUCH_QUERY } from "./src/styles/inputMode.ts";

/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
    "./node_modules/@material-tailwind/react/**/*.{js,ts,jsx,tsx}",
  ],

  // Tailwind CSS Config
  theme: {
    extend: {
      fontFamily: {
        sans: ['Ubuntu Sans Mono', 'sans-serif'],
        header: ['Roboto Mono', 'sans-serif'],
        body: ['Ubuntu Sans Mono', 'sans-serif'],
        barcode: ['Libre Barcode 39 Extended', 'system-ui'],
      },
      colors: {
        ...appColors,
      },
      keyframes: {
        fadeout: {
          '0%': { opacity: '1' },
          '90%': { opacity: '1' },
          '100%': { opacity: '0' },
        },
        clickPing: {
          '0%': { transform: 'translate(-50%, -50%) scale(0.4)', opacity: '0.9' },
          '100%': { transform: 'translate(-50%, -50%) scale(2)', opacity: '0' },
        },
      },
      animation: {
        fadeout: 'fadeout linear forwards',
        clickPing: 'clickPing 450ms ease-out forwards',
      },
    },
  },

  // Material Tailwind Config
  plugins: [
    // Input-mode variants: pick mouse/keyboard vs touch UI by the primary pointer, not window width.
    // Use screen sizes (md:, xl:, ...) only for "does it fit" decisions.
    function ({ addVariant }) {
      addVariant('touch', `@media ${TOUCH_QUERY}`);
      addVariant('desktop', `@media not all and ${TOUCH_QUERY}`);
    },
    function ({ addComponents }) {
      addComponents({
        '.whybox': {
          '@apply flex-1 border-2 rounded-lg bg-ink shadow-lg h-full p-2 md:p-3 flex flex-col items-center justify-center gap-4 md:gap-3': {}
        }
      })
    },
    mtConfig
  ]

};
