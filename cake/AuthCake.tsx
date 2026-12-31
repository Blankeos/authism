import { createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { C, cookie, LAYERS, pearl, PLATE, plate, slab, type Theme, type Write } from './art';

/** One sign-in, down through the cake and back up as a cookie. */
const TRIP = [
  { layer: 0, say: 'You press Sign in.' },
  { layer: 1, say: 'A route checks the request.' },
  { layer: 2, say: 'You prove it’s you.' },
  { layer: 3, say: 'A session starts.' },
  { layer: 4, say: 'Your database keeps a hash of its token.' },
  { layer: 1, say: 'The token goes into a cookie.', up: true },
  { layer: 0, say: 'You’re in.', up: true },
];

const GAP = 44;
const STEP_MS = 1900;
/** Where the page layer sits when the cake is fully open. */
const TOP = 244;
const BASE = TOP + LAYERS.length * C.slab;
const HEIGHT = BASE + 82;

const write: Write = (text, x, y, size, fill, anchor = 'start') =>
  `<text x="${x}" y="${y}" font-size="${size}" font-weight="700" fill="${fill}" text-anchor="${anchor}">${text}</text>`;

const colors = { top: 'var(--plate-top)', rim: 'var(--plate-rim)', under: 'var(--plate-under)' };
const art = LAYERS.map((_, i) => slab(i, TOP + i * C.slab, write));

const plateVars = (t: Theme) => `--plate-top:${PLATE[t].top};--plate-rim:${PLATE[t].rim};--plate-under:${PLATE[t].under};`;

const css = `
.auth-cake{${plateVars('light')}--ring:#1f5fbf;width:100%;max-width:560px;margin-inline:auto;text-align:center;font-family:inherit}
@media (prefers-color-scheme:dark){.auth-cake:not([data-theme=light]){${plateVars('dark')}--ring:#8ab8ff}}
.auth-cake[data-theme=dark]{${plateVars('dark')}--ring:#8ab8ff}
.auth-cake svg{display:block;width:100%;height:auto;overflow:visible;user-select:none;-webkit-user-select:none}
.auth-cake .move{transition:transform .7s cubic-bezier(.3,.9,.3,1)}
.auth-cake .trip{transition:transform 1s cubic-bezier(.5,0,.3,1),opacity .25s}
.auth-cake .pick{fill:transparent;cursor:pointer;outline:none;-webkit-tap-highlight-color:transparent}
.auth-cake .pick:focus-visible{stroke:var(--ring);stroke-width:5}
.auth-cake .say{margin:0 auto;min-height:1.5em;font-size:17px;line-height:1.5;text-wrap:balance}
.auth-cake button{margin-top:20px;min-height:48px;padding:0 24px;border:0;border-radius:24px;background:#b4213f;color:#fff6e6;font:inherit;font-size:16px;font-weight:700;cursor:pointer}
.auth-cake button:hover{background:#9c1937}
.auth-cake button:focus-visible{outline:3px solid var(--ring);outline-offset:3px}
@media (max-width:374px){.auth-cake .say{min-height:3em}}
@media (prefers-reduced-motion:reduce){.auth-cake .move,.auth-cake .trip{transition:none}}
`;

export interface AuthCakeProps {
  /** Leave out to follow the system. */
  theme?: Theme;
}

export function AuthCake(props: AuthCakeProps) {
  const [picked, setPicked] = createSignal<number>();
  const [step, setStep] = createSignal<number>();
  const [still, setStill] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;

  onMount(() => {
    const query = matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => {
      setStill(query.matches);
      stop();
    };
    setStill(query.matches);
    query.addEventListener('change', update);
    onCleanup(() => query.removeEventListener('change', update));
  });
  onCleanup(() => clearTimeout(timer));

  function stop() {
    clearTimeout(timer);
    setStep(undefined);
  }

  function pick(i: number) {
    stop();
    setPicked(picked() === i ? undefined : i);
  }

  /** Plays by itself, or one press at a time when motion is reduced. */
  function next() {
    const at = step();
    clearTimeout(timer);
    if (at === TRIP.length - 1) return stop();
    setPicked(undefined);
    setStep(at === undefined ? 0 : at + 1);
    if (!still()) timer = setTimeout(next, step() === TRIP.length - 1 ? STEP_MS * 1.4 : STEP_MS);
  }

  /** The space under each layer: all of them on a trip, or either side of the picked one. */
  const gaps = createMemo((): number[] =>
    LAYERS.slice(1).map((_, i) => (step() !== undefined || picked() === i || picked() === i + 1 ? GAP : 0)),
  );
  const open = () => gaps().reduce((a, b) => a + b, 0);
  /** Keeps the cake in the middle, however far it is open. */
  const settle = () => (open() - GAP * (LAYERS.length - 1)) / 2;
  const lift = (i: number) => settle() - gaps().slice(i).reduce((a, b) => a + b, 0);

  const trip = () => (step() === undefined ? undefined : TRIP[step()!]);
  const at = (i: number) => `translateY(${TOP + i * C.slab + 40 + lift(i)}px)`;
  /** The cookie waits at the bottom of the cake until it is its turn. */
  const cookieAt = () => (!trip() ? 0 : trip()!.up ? trip()!.layer : 4);
  const pearlAt = () => (!trip() ? 0 : trip()!.up ? 4 : trip()!.layer);

  const say = () => trip()?.say ?? (picked() === undefined ? undefined : LAYERS[picked()!].line);
  const label = () => {
    if (step() === undefined) return 'Follow a sign-in';
    if (!still()) return 'Stop';
    return step() === TRIP.length - 1 ? 'Done' : 'Next';
  };

  return (
    <div class="auth-cake" data-theme={props.theme}>
      <style>{css}</style>
      <svg viewBox={`0 0 720 ${HEIGHT}`} role="group" aria-label="Auth as a layer cake">
        <g aria-hidden="true">
          <g class="move" style={{ transform: `translateY(${settle()}px)` }} innerHTML={plate(BASE, colors)} />
          <For each={LAYERS.map((_, i) => LAYERS.length - 1 - i)}>
            {(i) => <g class="move" style={{ transform: `translateY(${lift(i)}px)` }} innerHTML={art[i]} />}
          </For>
          <g
            class={trip() ? 'trip' : 'move'}
            style={{ transform: at(pearlAt()), opacity: trip()?.up ? 0 : 1 }}
            innerHTML={pearl(C.mid - C.lane, 0)}
          />
          <g
            class={trip() ? 'trip' : 'move'}
            style={{ transform: at(cookieAt()), opacity: trip() && !trip()!.up ? 0 : 1 }}
            innerHTML={cookie(C.mid + C.lane, 0, 18)}
          />
        </g>
        <For each={LAYERS}>
          {(layer, i) => (
            <rect
              class="pick move"
              style={{ transform: `translateY(${lift(i())}px)` }}
              x={C.left}
              y={TOP + i() * C.slab}
              width={C.right - C.left}
              height={C.slab}
              rx="6"
              role="button"
              tabindex="0"
              aria-label={layer.name}
              aria-pressed={picked() === i()}
              onClick={() => pick(i())}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' && e.key !== ' ') return;
                e.preventDefault();
                pick(i());
              }}
            />
          )}
        </For>
      </svg>
      <p class="say" aria-live="polite">
        <Show when={say()} fallback="Auth runs through every layer. Pick one.">
          {say()}
        </Show>
      </p>
      <button type="button" onClick={() => (step() !== undefined && !still() ? stop() : next())}>
        {label()}
      </button>
    </div>
  );
}
