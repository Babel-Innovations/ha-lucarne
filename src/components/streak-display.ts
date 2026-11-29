import { LitElement, html, css } from 'lit';
import { customElement, property } from 'lit/decorators.js';

/** One stat segment: flame + day count over a caption. An unlit (zero) streak
 *  greys the flame out so the state reads at a distance without the caption. */
@customElement('lucarne-streak-display')
export class LucarneStreakDisplay extends LitElement {
  static styles = css`
    :host {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 2px;
      padding: 8px 6px;
      font-family: var(--primary-font-family, sans-serif);
      text-align: center;
    }
    .value {
      display: flex;
      align-items: center;
      gap: 4px;
      line-height: 1;
    }
    /* Grows with the streak but stays inside the 1.75rem box the points
       segment uses too, so both halves keep one baseline. */
    .flame {
      font-size: 1.35rem;
      line-height: 1;
      display: inline-block;
      transform-origin: 50% 85%;
    }
    .flame.milestone-2 { transform: scale(1.1); }
    .flame.milestone-3 { transform: scale(1.2); }
    .flame.milestone-4 { transform: scale(1.3); }
    .flame.milestone-5 { transform: scale(1.4); }
    .flame.unlit {
      filter: grayscale(1);
      opacity: 0.45;
    }
    .count {
      font-size: 1.5rem;
      font-weight: 800;
      font-variant-numeric: tabular-nums;
      color: var(--primary-text-color, #212121);
    }
    .count.unlit {
      color: var(--secondary-text-color, #727272);
    }
    .label {
      font-size: 0.72rem;
      color: var(--secondary-text-color, #727272);
    }
  `;

  @property({ type: Number }) streak = 0;

  private _milestoneClass(s: number): string {
    if (s >= 30) return 'milestone-5';
    if (s >= 14) return 'milestone-4';
    if (s >= 7) return 'milestone-3';
    if (s >= 3) return 'milestone-2';
    if (s >= 1) return 'milestone-1';
    return 'unlit';
  }

  render() {
    const s = isNaN(this.streak) ? 0 : this.streak;
    const label = s === 0 ? 'start today' : 'day streak';
    const unlit = s === 0 ? 'unlit' : '';
    return html`
      <div class="value">
        <span class="flame ${this._milestoneClass(s)}" aria-hidden="true">🔥</span>
        <span class="count ${unlit}">${s}</span>
      </div>
      <div class="label">${label}</div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'lucarne-streak-display': LucarneStreakDisplay;
  }
}
