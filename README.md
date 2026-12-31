# Floor Plan Studio

Floor Plan Studio is an interactive planning tool for designing rooms, arranging furniture, reviewing layout options, and exporting floor-plan drawings.

**Live app:** https://flatplan-studio.ai.studio/

## Features

- Simple and advanced floor-plan editing modes
- Preset rooms and blank-plan creation
- Furniture catalog and category mappings
- Room dimensions, wall settings, and walkway controls
- 2D plan canvas and 3D/advanced views
- AI-assisted layout generation and review tools
- Photo/scan room overlay support
- SVG and JSON export
- Firebase sign-in and project persistence

## Run locally

1. Install dependencies:

   ```bash
   bun install
   ```

2. Copy `.env.example` to `.env` and configure the app URL and Firebase settings.
3. Start the development server:

   ```bash
   bun run dev
   ```

4. Open `http://localhost:3000` unless the server reports a different URL.

## Environment variables

- `GEMINI_API_KEY` - required for Gemini-powered layout features
- `APP_URL` - public URL used for app links and API requests

Firebase configuration is stored in `firebase-applet-config.json`. Update it for the Firebase project you want to use.

## Scripts

- `bun run dev` - start the Express and Vite development server
- `bun run build` - create a production build
- `bun run preview` - preview the production build
- `bun run lint` - run the TypeScript checker
