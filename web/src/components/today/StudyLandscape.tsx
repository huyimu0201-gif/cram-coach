/** Static vector in theme colors. No canvas, timer or external image request. */
export function StudyLandscape() {
  return <svg className="nw-landscape" aria-hidden="true" viewBox="0 0 380 248" preserveAspectRatio="xMaxYMax meet" fill="none">
    <circle cx="263" cy="92" r="61" fill="var(--sun)" opacity=".13" />
    <circle cx="263" cy="92" r="46" fill="var(--sun)" opacity=".82" />
    <g stroke="var(--accent)" strokeWidth="1.5" strokeLinecap="round" opacity=".8">
      <path d="M165 80q6 0 10 5 5-7 13-8M190 61q5 0 8 4 3-5 9-6M142 67q4 0 7 3 3-4 7-5" />
    </g>
    <g fill="var(--card)" opacity=".88">
      <path d="M201 108q8-7 15-6 6-13 18-6 12-2 17 5l40 4-24 3z" />
      <path d="M305 78q7-4 13-4 10-16 24-4 8-1 11 3l27 4z" />
    </g>
    <path fill="var(--ridge)" d="M0 245q48-47 85-62l65-38 22 4 49-30 30 15q13-2 23 6l59-44L380 93v155H0z" />
    <path fill="var(--accent)" opacity=".14" d="M69 248l80-50 40-21 49-9 56-46 19-5 32-17 35-14v162z" />
    <path fill="var(--ridge)" d="M30 248q12-12 48-24l67-40 38-12 43-27 25 5 34-22 25-1 32-20 38 2v139z" />
    <path fill="var(--accent)" opacity=".29" d="M27 248l54-17 59-35 29-5 16-8 36-30 30-7 34-19 25 1 29-21 41 2v139z" />
    <path stroke="var(--card)" opacity=".75" strokeWidth="1.4" d="M183 193q59-34 99-52 17-8 37-8t61-13M104 229q55-21 100-45t100-38q40-7 76-16" />
    <path fill="var(--accent)" opacity=".34" d="M67 248q40-16 77-23t68-19l79-39q32-14 55-31l34-8v120z" />
    <path fill="var(--card)" opacity=".84" d="M120 248q20-9 105-23c39-8-30-19 18-35 23-9 66-14 56-23-5-5-36-3-30-13 3-6 25-12 41-24-13 12-59 27-26 30 46 3 21 16-10 23-69 16-11 23-22 35-7 9-36 8-66 17l-28 13z" />
    <g stroke="var(--accent)" strokeLinecap="round" strokeWidth="2"><path d="M310 127V91" /></g>
    <path fill="var(--solid)" d="M310 91c9 7 16-3 25 2l-6 7 6 7c-9-5-16 5-25-2z" />
    <path fill="var(--accent)" opacity=".62" d="M198 248c38-21 85-24 111-46l71-23v69z" />
    <g fill="var(--accent)" opacity=".73">
      {[[319,201,.8],[340,201,1.4],[362,195,1.05],[376,191,1.56],[292,224,.7],[177,209,.68],[167,214,.46]].map(([x,y,k]) =>
        <path key={x} transform={'translate(' + x + ' ' + y + ') scale(' + k + ')'}
          d="M-1 2v-8h-8l5-9h-3l5-9h-2l4-11 5 11H3l5 9H5l5 9H1v8z" />)}
    </g>
    <path fill="var(--accent)" opacity=".85" d="M277 248q43-30 103-36v36z" />
  </svg>;
}
