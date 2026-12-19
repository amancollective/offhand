// Writes the prompt a video model gets for one scene.
// Runs on the server and in the browser.

const ASPECT_WORDS = { '9:16': 'vertical 9:16 phone video', '1:1': 'square 1:1 video', '16:9': 'horizontal 16:9 video' };

export const STYLES = {
  selfie: 'Handheld selfie video filmed on a phone, natural light, casual and unpolished, the presenter talks straight to the camera.',
  desk: 'Filmed on a phone propped on a desk, soft daylight from a window, the presenter talks to the camera.',
  walk: 'Walking-and-talking selfie video outdoors on a sunny street, phone held at arm\'s length, natural movement.',
  studio: 'Clean, bright studio with a plain background, presenter talks to the camera, light camera movement.',
};

/**
 * scene: {line, seconds, shot}; presenter: {description, voice, setting};
 * brief: the product brief; options: {aspect, style, showProduct, language}.
 */
export function buildPrompt({ scene, presenter = {}, brief = {}, aspect = '9:16', style = 'selfie', showProduct = true, language }) {
  const parts = [];
  parts.push(`A ${ASPECT_WORDS[aspect] ?? 'video'}. ${STYLES[style] ?? STYLES.selfie}`);
  const who = String(presenter.description || 'A friendly presenter in their late twenties').trim();
  parts.push(`Presenter: ${who.replace(/[.]?$/, '.')} An invented person, not anyone real.`);
  if (presenter.setting) parts.push(`Setting: ${String(presenter.setting).trim().replace(/[.]?$/, '.')}`);
  if (showProduct && brief.product) {
    parts.push(scene.shot === 'hook'
      ? `The presenter holds up ${brief.product}${brief.category ? ` (a ${brief.category})` : ''} toward the camera.`
      : `${brief.product} is visible in the presenter's hand or on the table.`);
  }
  const lang = language || brief.language || 'English';
  const voice = presenter.voice ? `, in a ${String(presenter.voice).trim().replace(/[.]$/, '')} voice` : '';
  parts.push(`The presenter says, in ${lang}${voice}: "${String(scene.line).replace(/"/g, "'")}"`);
  parts.push(`Lip-synced speech, no on-screen text, no subtitles, no logos other than the product's own. About ${scene.seconds} seconds.`);
  return parts.join('\n');
}
