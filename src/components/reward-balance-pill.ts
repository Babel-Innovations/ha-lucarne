import { LitElement, html, css } from 'lit';
import { customElement, property } from 'lit/decorators.js';

/** The tappable points segment of a member column's stats bar. Ready = a reward
 *  is within reach; it takes the same primary fill as the rewards modal's Claim
 *  buttons, so the two read as one affordance. */
@customElement('lucarne-reward-balance-pill')
export class LucarneRewardBalancePill extends LitElement {
  static styles = css`
    :host {
      display: flex;
      font-family: var(--primary-font-family, sans-serif);
    }
    button {
      flex: 1 1 auto;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 2px;
      min-width: 44px;
      min-height: 44px;
      padding: 8px 6px;
      border: none;
      border-radius: inherit;
      background: transparent;
      color: var(--primary-text-color, #212121);
      font: inherit;
      cursor: pointer;
      transition: background-color 0.15s, transform 0.1s;
    }
    button:active {
      transform: scale(0.96);
    }
    button:focus-visible {
      outline: 2px solid var(--primary-color, #03a9f4);
      outline-offset: -3px;
    }
    .value {
      display: flex;
      align-items: center;
      gap: 4px;
      line-height: 1;
    }
    .star {
      font-size: 1.35rem;
      line-height: 1;
    }
    .count {
      font-size: 1.5rem;
      font-weight: 800;
      font-variant-numeric: tabular-nums;
    }
    .label {
      font-size: 0.72rem;
      color: var(--secondary-text-color, #727272);
    }
    button.ready {
      background: var(--primary-color, #03a9f4);
      color: var(--text-primary-color, #fff);
    }
    button.ready .label {
      color: inherit;
      font-weight: 600;
    }
    @media (prefers-reduced-motion: reduce) {
      button { transition: none; }
      button:active { transform: none; }
    }
  `;

  @property({ type: Number }) balance = 0;
  @property({ type: Boolean }) affordable = false;
  @property({ attribute: 'member-name' }) memberName = '';
  @property({ attribute: 'member-slug' }) memberSlug = '';

  render() {
    const shown = this.balance < 0 ? `−${Math.abs(this.balance)}` : String(this.balance);
    const unit = this.balance === 1 ? 'point' : 'points';
    const label = `${this.memberName}: ${this.balance} ${unit}${this.affordable ? ', a reward is ready' : ''}`;
    return html`
      <button type="button" class=${this.affordable ? 'ready' : ''} aria-label=${label} @click=${this._onClick}>
        <span class="value" aria-hidden="true"><span class="star">⭐</span><span class="count">${shown}</span></span>
        <span class="label" aria-hidden="true">${this.affordable ? 'reward ready' : unit}</span>
      </button>
    `;
  }

  private _onClick() {
    this.dispatchEvent(
      new CustomEvent('rewards-open', {
        detail: { memberSlug: this.memberSlug },
        bubbles: true,
        composed: true,
      }),
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'lucarne-reward-balance-pill': LucarneRewardBalancePill;
  }
}
