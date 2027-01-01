import { useId, type ReactNode } from 'react';
import { letterOf, pictureOf, useBranding, usePictureGround, useSolid, useWideLogo, type MascotKind } from './look';
import './mascot.css';

/** What the mascot is doing. `talking` is only for a voice that is heard, not for text that is being written. `still` is the logo: the same drawing without any movement. */
export type Mood = 'sorry' | 'idle' | 'listening' | 'thinking' | 'talking' | 'asleep' | 'still';

const FUZZ = '#7b5836';
const FACE = '#2a2118';
const SEEDS = Array.from({ length: 14 }, (_, i) => (i + 0.5) * (360 / 14));

function Eyes({ mood }: { mood: Mood }) {
  if (mood === 'asleep') return <path d="M41 57q5 5 10 0M69 57q5 5 10 0" fill="none" stroke={FACE} strokeWidth="3.5" strokeLinecap="round" />;
  const [dx, dy] = mood === 'thinking' ? [2.5, -3] : [0, 0];
  const size = mood === 'listening' ? 8.2 : 7.2;
  return (
    <g className="eyes">{[46, 74].map((x) => (
      <g key={x}>
        <circle cx={x} cy="55" r={size + 2.3} fill="#fff" />
        <circle cx={x + dx} cy={55 + dy} r={size - 1} fill={FACE} />
        <circle cx={x + dx + 2.2} cy={52.5 + dy} r="2.1" fill="#fff" />
      </g>
    ))}</g>
  );
}

function Mouth({ mood }: { mood: Mood }) {
  if (mood === 'talking') {
    return (
      <g className="mouth">
        <path d="M49 69q11 -3 22 0q-1 16 -11 16t-11 -16z" fill={FACE} />
        <path d="M53.5 80q6.5 -5 13 0q-2.5 5 -6.5 5t-6.5 -5z" fill="#e8756a" />
      </g>
    );
  }
  if (mood === 'sorry') return <path d="M53 78q7-6 14 0" fill="none" stroke={FACE} strokeWidth="3.5" strokeLinecap="round" />;
  if (mood === 'thinking') return <path d="M56 75h9" stroke={FACE} strokeWidth="3.5" strokeLinecap="round" />;
  return <path d="M51 71q9 9 18 0" fill="none" stroke={FACE} strokeWidth="3.5" strokeLinecap="round" />;
}

const Legs = ({ color }: { color: string }) => (
  <g stroke={color} strokeWidth="6" strokeLinecap="round" fill="none">
    <path d="M47 104v9h-5M73 104v9h5" />
    <path className="arm left" d="M17 70q-9 3 -10 12" />
    <path className="arm right" d="M103 70q9 3 10 12" />
  </g>
);
const Face = ({ mood }: { mood: Mood }) => <><Eyes mood={mood} /><Mouth mood={mood} /></>;

/** Half a kiwi fruit, the mascot of the app itself. */
const kiwi = (mood: Mood) => <>
  <Legs color={FUZZ} />
  <g className="body">
    <path d="M60 14q-1 -7 -7 -9M61 14q1 -6 7 -8M56 15q-4 -4 -10 -3" fill="none" stroke={FUZZ} strokeWidth="3" strokeLinecap="round" />
    <ellipse cx="60" cy="61" rx="49" ry="48" fill={FUZZ} />
    <ellipse cx="60" cy="61" rx="44" ry="43" fill="#7fb234" />
    <ellipse cx="60" cy="61" rx="37" ry="36" fill="#9ccb48" />
    <g className="seeds" fill={FACE}>{SEEDS.map((a) => <ellipse key={a} cx="60" cy="25.5" rx="1.7" ry="3.3" transform={`rotate(${a} 60 61)`} />)}</g>
    <ellipse cx="60" cy="64" rx="28" ry="25" fill="#f1f3cf" />
    <Face mood={mood} />
  </g>
</>;
const cat = (mood: Mood) => <>
  <path className="tail" d="M88 100q24 2 22 -20" fill="none" stroke="#d98f45" strokeWidth="8" strokeLinecap="round" />
  <Legs color="#c67c35" />
  <g className="body">
    <path d="M19 47l2 -36q1 -5 5 -2l25 18zM101 47l-2 -36q-1 -5 -5 -2l-25 18z" fill="#d98f45" stroke="#d98f45" strokeWidth="5" strokeLinejoin="round" />
    <path d="M27 36l1 -18l14 11zM93 36l-1 -18l-14 11z" fill="#f5c0ae" />
    <ellipse cx="60" cy="64" rx="48" ry="45" fill="#eba95f" />
    <path d="M60 21v13M49 23l2 10M71 23l-2 10M14 58l11 2M14 70l11 -1M106 58l-11 2M106 70l-11 -1" stroke="#c67c35" strokeWidth="4.5" strokeLinecap="round" />
    <ellipse cx="60" cy="77" rx="25" ry="19" fill="#fdf0dd" />
    <path d="M56 65h8l-4 5z" fill="#d9705f" stroke="#d9705f" strokeWidth="2" strokeLinejoin="round" />
    <Eyes mood={mood} />
    <g transform="translate(0 3)"><Mouth mood={mood} /></g>
  </g>
</>;
const robot = (mood: Mood) => <>
  <Legs color="#667b88" />
  <g className="body">
    <path d="M60 22v-9" stroke="#667b88" strokeWidth="5" strokeLinecap="round" />
    <circle className="light" cx="60" cy="9" r="6" fill="var(--fill)" />
    <rect x="8" y="33" width="12" height="20" rx="5" fill="#667b88" /><rect x="100" y="33" width="12" height="20" rx="5" fill="#667b88" />
    <rect x="14" y="20" width="92" height="87" rx="24" fill="#9db1bc" />
    <rect x="22" y="28" width="76" height="66" rx="18" fill="#cfdde4" />
    <path d="M50 101h20" stroke="#667b88" strokeWidth="4" strokeLinecap="round" />
    <Face mood={mood} />
  </g>
</>;
/** In the colour of the organization. */
const drop = (mood: Mood) => <>
  <Legs color="color-mix(in srgb, var(--fill), #000 25%)" />
  <g className="body">
    <path d="M60 8c13 20 48 34 48 62a48 41 0 0 1 -96 0c0 -28 35 -42 48 -62z" fill="var(--fill)" stroke="var(--fill-edge)" strokeWidth="2" />
    <path d="M27 62q3 -12 13 -20" fill="none" stroke="#fff" strokeOpacity=".55" strokeWidth="5" strokeLinecap="round" />
    <ellipse cx="60" cy="67" rx="31" ry="27" fill="color-mix(in srgb, var(--fill), #fff 86%)" />
    <g transform="translate(0 2)"><Face mood={mood} /></g>
  </g>
</>;
/** What a letter or a logo cannot say with a face: working, listening, talking or something that went wrong. */
const Signs = ({ mood }: { mood: Mood }) => <>
  <rect className="ring" x="5" y="5" width="110" height="110" rx="31" fill="none" stroke="var(--accent)" strokeWidth="5" strokeLinecap="round" pathLength="100" strokeDasharray={mood === 'thinking' ? '22 78' : undefined} />
  {mood === 'talking' && <g className="bars"><circle cx="98" cy="98" r="17" fill="var(--accent)" stroke="var(--bg)" strokeWidth="4" />{[89.5, 96, 102.5].map((x) => <rect key={x} x={x} y="89" width="4" height="18" rx="2" fill="var(--on-accent)" />)}</g>}
  {mood === 'sorry' && <g><circle cx="98" cy="98" r="17" fill="var(--bad)" stroke="var(--bg)" strokeWidth="4" /><path d="M98 89v10M98 106v.5" stroke="var(--bg)" strokeWidth="5" strokeLinecap="round" /></g>}
</>;
const letter = (mood: Mood, name: string) => <>
  <g className="body tile">
    <rect x="12" y="12" width="96" height="96" rx="26" fill="var(--fill)" stroke="var(--fill-edge)" strokeWidth="2" />
    <text x="60" y="61" textAnchor="middle" dominantBaseline="central" fontWeight="700" fontSize="58" fill="var(--on-fill)">{letterOf(name)}</text>
  </g>
  <Signs mood={mood} />
</>;
function Picture({ href, mood }: { href: string; mood: Mood }) {
  const id = useId(), ground = usePictureGround();
  // A logo with nothing around it gets some air. One with its own background fills the tile.
  const edge = useSolid() ? 0 : 12, size = 96 - 2 * edge;
  return <>
    <clipPath id={id}><rect x="12" y="12" width="96" height="96" rx="24" /></clipPath>
    <g className="body tile"><rect x="12" y="12" width="96" height="96" rx="24" fill={ground} /><image href={href} x={12 + edge} y={12 + edge} width={size} height={size} clipPath={`url(#${id})`} /><rect x="12" y="12" width="96" height="96" rx="24" fill="none" stroke="var(--line)" strokeWidth="2" /></g>
    <Signs mood={mood} />
  </>;
}
const DRAWN: Record<Exclude<MascotKind, 'picture'>, (mood: Mood, name: string) => ReactNode> = { kiwi, cat, robot, drop, letter };

/**
 * The assistant's face. Every organization chooses one. Those with eyes and a mouth share them, so a new one only
 * needs a body. It is decoration; the text around it says the same.
 */
export function Mascot({ mood = 'still', level, className = '', kind }: { mood?: Mood; /** How loud the user speaks, 0 to 1. Leave it out to set --level on an element around it instead. */ level?: number; className?: string; /** Another one than the organization has now. */ kind?: MascotKind }) {
  const branding = useBranding();
  const wide = useWideLogo();
  const shown = kind ?? branding.look.mascot;
  return (
    <svg className={`mascot ${mood} as-${shown} ${className}`} viewBox="0 0 120 120" aria-hidden="true" style={level === undefined ? undefined : { '--level': level } as React.CSSProperties}>
      {shown === 'picture' && (!wide || kind) ? <Picture href={pictureOf(branding)} mood={mood} /> : DRAWN[shown === 'picture' ? 'letter' : shown](mood, branding.look.assistantName || branding.name || 'Aissistent')}
    </svg>
  );
}

export const Logo = () => { const branding = useBranding(); const solid = useSolid(), wide = useWideLogo(), ground = usePictureGround(); return <span className={`logo ${solid && !wide ? 'solid' : ''}`} style={{ background: ground }}><img src={pictureOf(branding)} alt="" /></span>; };
/** Large and at the front door: a logo as it is, also a wide one. Otherwise the mascot. */
export function Emblem({ mood }: { mood: Mood }) {
  const branding = useBranding();
  return branding.look.mascot === 'picture' && mood !== 'sorry' ? <Logo /> : <Mascot className="mark" mood={mood} />;
}
/** In the corner of the app. A wide logo stands there in its own form. */
export function Corner() {
  return useWideLogo() ? <Logo /> : <Mascot className="mark" />;
}
