/** A local skyline drawn with the same palette as the portal chrome. */
export function CareSkyline() {
  return (
    <svg className="na-skyline" viewBox="0 0 540 184" fill="none" aria-hidden="true">
      <g fill="var(--sun)">
        <circle cx="358" cy="100" r="74" />
        <circle cx="358" cy="100" r="84" fill="none" stroke="currentColor" opacity=".23" />
      </g>
      <g stroke="var(--horizon)" strokeWidth="1.5" strokeLinecap="round">
        <path d="M213 47h64m-53-6h29m156 12h68m-47-6h22M101 95h76m-56-6h19" opacity=".65"/>
        <path d="M310 37q5-2 9 3 3-7 10-7m-41 22q6-1 9 4 2-5 8-6m143 16q5 0 8 5 4-6 11-6"/>
      </g>
      <path fill="var(--ridge)" d="M0 184Q110 161 165 115T341 110Q398 137 456 109Q510 83 541 85V184Z"/>
      <path fill="var(--horizon)" opacity=".44" d="M84 173v-37h22v-18h23v20h21v-29h21v31h15V82h7v-5h22v28h20v43h150v-47h16V86h25v43h14v-18h26V95h9v-6h23v43h42v52H84Z"/>
      <g fill="var(--city-dark)">
        <path d="M154 163v-52l-5-3 5-2v-4q0-7 9-10l2-7 2 7q9 3 9 10v4l5 2-5 3v52zM393 169v-53l-5-3 5-2v-3q0-7 9-10l2-7 2 7q9 3 9 10v3l5 2-5 3v53z"/>
        <path d="M172 124h45v37h-45zM346 121h56v42h-56z"/>
        <path d="M433 171v-42h60v42zM448 129v-9h30v9z"/>
      </g>
      <g fill="var(--city)">
        {[157,164,171,396,403,410].map((x,i)=><rect key={x} x={x} y={i<3?114:119} width="3" height="11" rx="1.5"/>)}
        {[180,190,200,377,387,444,453,462,471,480].map(x=><rect key={x} x={x} y="133" width="4" height="10" rx="2"/>)}
      </g>
      <path fill="var(--city-dark)" d="M205 166V92h41V62h36V52h52v11h20v35h22v68Z"/>
      <path fill="var(--city)" d="M205 166V92h41V62h73v104zM336 98h26v68h-26z"/>
      <path fill="var(--paper)" d="M246 62h73v104h-73z"/>
      <path fill="var(--city-dark)" d="M241 57h83v6h-83zM200 88h46v5h-46zM267 135h31v31h-31z"/>
      <path fill="var(--sun)" d="M278 69h9v9h9v9h-9v9h-9v-9h-9v-9h9z"/>
      <g fill="var(--city-dark)">
        {[212,224,236,254,267,280,293,306,342,353].map(x=><path key={x} d={`M${x} 104h6v9h-6z m0 16h6v9h-6z`} />)}
      </g>
      <path d="M0 184Q119 130 185 147T350 146Q430 129 540 160V184Z" fill="var(--grove)"/>
      {[90,122,195,224,343,368,427,482,514].map((x,i)=>(
        <g key={x} transform={`translate(${x} ${i%3===0?157:166}) scale(${i%2===0?1:.76})`}>
          <path d="M-15-22C-15-49-5-62 0-62S15-46 15-22C15-3-15-3-15-22Z" fill={i%3===0?'var(--city-dark)':'var(--pine)'}/>
          <path d="M0 1v-44m0 23-7-8m7-2 6-6" stroke="var(--paper)" opacity=".7" strokeWidth="1.6"/>
        </g>
      ))}
      <path fill="var(--city-dark)" d="M0 184Q158 133 287 163T540 148V184Z"/>
      <path fill="var(--pine)" d="M204 184Q343 133 540 172V184Z"/>
      <path d="M282 135q-20 10 14 15t-28 34h62q38-25-15-31t-33-18" fill="var(--paper)" opacity=".8"/>
    </svg>
  );
}
