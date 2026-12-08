/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Cairo', '"IBM Plex Sans Arabic"', 'Tahoma', 'Arial', 'sans-serif'],
      },
    },
  },
  plugins: [],
};
