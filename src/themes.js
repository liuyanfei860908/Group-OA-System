import { HttpError } from './errors.js';

const presets = [
  { id: 'classic', label: '经典蓝' },
  { id: 'pine', label: '松柏绿' },
  { id: 'twilight', label: '暮光紫' },
  { id: 'sand', label: '暖砂棕' },
  { id: 'graphite', label: '石墨灰' },
  { id: 'obsidian', label: '曜石黑 · 磨砂玻璃' },
  { id: 'new-year-2027', label: '2027 羊年迎春' },
];
const themeColumns = 'theme_default AS "defaultTheme", theme_published AS "publishedThemes"';

async function themeSettings(db, lock = '') {
  const { rows: [settings] } = await db.query(`SELECT ${themeColumns} FROM system_settings WHERE id = 1 ${lock}`);
  return settings;
}

function userTheme(settings, preference) {
  const { defaultTheme, publishedThemes } = settings;
  return {
    defaultTheme,
    selectedTheme: publishedThemes.includes(preference) ? preference : null,
    choices: presets.filter(theme => publishedThemes.includes(theme.id)),
  };
}

export async function readUserTheme(db, userId) {
  const { rows: [row] } = await db.query(`SELECT ${themeColumns}, u.theme_key
    FROM system_settings CROSS JOIN users u WHERE system_settings.id = 1 AND u.id = $1`, [userId]);
  return userTheme(row, row.theme_key);
}

export function mountThemes(app, { pool, transaction, audit }) {
  app.get('/api/themes', async (req, res) => {
    res.json(await readUserTheme(pool, req.user.id));
  });

  app.put('/api/themes', async (req, res) => {
    const { themeId } = req.body ?? {};
    const selected = await transaction(pool, async db => {
      const settings = await themeSettings(db, 'FOR SHARE');
      if (themeId !== null && !settings.publishedThemes.includes(themeId)) {
        throw new HttpError(400, '该主题未发布，请从当前主题列表选择。');
      }
      const { rowCount } = await db.query(
        'UPDATE users SET theme_key = $1 WHERE id = $2 AND active AND deleted_at IS NULL',
        [themeId, req.user.id]);
      if (!rowCount) throw new HttpError(401, '账号状态已变更，请重新登录。');
      return userTheme(settings, themeId);
    });
    res.json(selected);
  });

  app.get('/api/admin/themes', async (_req, res) => {
    res.json({ presets, ...await themeSettings(pool) });
  });

  app.put('/api/admin/themes', async (req, res) => {
    const { defaultTheme, publishedThemes } = req.body ?? {};
    if (!Array.isArray(publishedThemes) || !publishedThemes.includes(defaultTheme) ||
        publishedThemes.some(id => !presets.some(theme => theme.id === id))) {
      throw new HttpError(400, '请选择要发布的主题，并从中设置默认主题。');
    }
    const current = {
      defaultTheme,
      publishedThemes: presets.filter(theme => publishedThemes.includes(theme.id)).map(theme => theme.id),
    };
    const theme = await transaction(pool, async db => {
      const previous = await themeSettings(db, 'FOR UPDATE');
      await db.query('UPDATE system_settings SET theme_default = $1, theme_published = $2 WHERE id = 1',
        [current.defaultTheme, current.publishedThemes]);
      await audit(db, req.user, 'settings.themes', 'system_settings', 1, { previous, current });
      return readUserTheme(db, req.user.id);
    });
    res.json({ presets, ...current, theme });
  });
}
