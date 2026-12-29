/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./views/**/*.ejs', './public/js/**/*.js'],
  theme: {
    extend: {
      colors: {
        accent: '#1d1d1f',
        accentLight: '#3a3a3c',
        pearl: '#eceef3',
      },
      borderRadius: {
        'bento': '22px',
        'bento-lg': '26px',
      },
    },
  },
  plugins: [],
};
