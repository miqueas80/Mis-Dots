/**
 * config.js — Configuración pública compartida de Mis Dots Studio (ES Module sin build step).
 */

export const GOOGLE_CLIENT_ID = '99045523351-5lt4c9dq7jif083461m98ujhe0nvosr5.apps.googleusercontent.com';

export const GOOGLE_OAUTH_AUTH_REF = 'google_oauth_token';

export const GOOGLE_OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/classroom.courses.readonly',
  'https://www.googleapis.com/auth/classroom.coursework.me.readonly',
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/calendar.readonly'
].join(' ');
