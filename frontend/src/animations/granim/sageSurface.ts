// Palette-locked gradient states for Granim. Neighbouring stops differ by only a few percent of
// lightness, so the surface reads as soft daylight moving across linen rather than as an effect.
export const SAGE_STATES = {
  'default-state': {
    gradients: [
      ['#F6F7F1', '#E7EDE3'],
      ['#FFFEFA', '#E3EADF'],
      ['#EEF1E8', '#F6F4EA'],
    ],
    transitionSpeed: 7000,
  },
};

export const SAGE_STATIC = 'linear-gradient(135deg, #F6F7F1 0%, #E7EDE3 100%)';
