/*
 * Copyright (c) University of Sheffield AMRC 2025.
 */

const animate = require("tailwindcss-animate")
/* @container and @md/name: variants, for panes that change width
 * without the viewport changing, such as the origin map editor with
 * the Addresses panel open. */
const container_queries = require("@tailwindcss/container-queries")

/** @type {import('tailwindcss').Config} */
module.exports = {
    darkMode: ['class'],
    content: [
    './src/**/*.{js,jsx,vue,ts}',
	],
  prefix: "",
  theme: {
  	container: {
  		center: true,
  		padding: '2rem',
  		screens: {
  			'2xl': '1400px'
  		}
  	},
  	extend: {
  		keyframes: {
  			'accordion-down': {
  				from: {
  					height: 0
  				},
  				to: {
  					height: 'var(--reka-accordion-content-height)'
  				}
  			},
  			'accordion-up': {
  				from: {
  					height: 'var(--reka-accordion-content-height)'
  				},
  				to: {
  					height: 0
  				}
  			}
  		},
  		animation: {
  			'accordion-down': 'accordion-down 0.2s ease-out',
  			'accordion-up': 'accordion-up 0.2s ease-out'
  		},
  		borderRadius: {
  			lg: 'var(--radius)',
  			md: 'calc(var(--radius) - 2px)',
  			sm: 'calc(var(--radius) - 4px)'
  		},
  		colors: {
  			/* Dark mode's greys, after Grafana's dark theme: near neutral,
  			 * with only a trace of blue, where Tailwind's slate is clearly
  			 * blue. 950 is the page, 900 a panel, 800 a border or a hover,
  			 * 200 body text and 400 quieter text. Light mode keeps slate. */
  			graphite: {
  				50: '#f0f0f4',
  				100: '#dcdce4',
  				200: '#ccccdc',
  				300: '#b0b1bf',
  				400: '#8e8e9e',
  				500: '#6c6d78',
  				600: '#4a4c54',
  				700: '#34363c',
  				800: '#26282e',
  				900: '#181b1f',
  				950: '#111217',
  			},
  		}
  	}
  },
  plugins: [animate, require("tailwindcss-animate"), container_queries],
}
