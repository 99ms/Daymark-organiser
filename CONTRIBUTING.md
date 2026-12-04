# Contributing to Daymark Organiser

Thank you for your interest in contributing to Daymark Organiser!

## Development Setup

Use Node.js 24 LTS and npm to match the deployment workflow.

1. Fork and clone the repository:
   ```bash
   git clone https://github.com/99ms/Daymark-organiser.git
   cd Daymark-organiser
   ```
2. Install dependencies:
   ```bash
   npm ci
   ```
3. Start the local development server:
   ```bash
   npm run dev
   ```

## Workflow & Guidelines

- **Branching**: Create a focused branch for your change (e.g. `feature/my-feature` or `fix/my-fix`).
- **Code Style**: Maintain existing TypeScript conventions, minimal dependencies, and clean code formatting.
- **Design Philosophy**: Keep the UI minimal, fast, desktop-friendly, and scannable. Avoid adding clutter or excessive visual elements.
- **Verification**: Run `npm test`, `npm run lint`, `npm run build`, and `git diff --check` before opening a pull request. Test the production preview under `/Daymark-organiser/`.

## Opening a Pull Request

Provide a clear summary of your changes, what problem they solve, and steps taken to test them.
