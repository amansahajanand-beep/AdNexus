import { postEventStream, toError } from './eventStream';

/**
 * Month-end forecast for one product. `onFigures` receives the exact projection straight away (with a rule-based
 * explanation); the promise resolves with the same figures plus the written explanation.
 */
export async function streamForecast(body, { signal, onFigures } = {}) {
  // Local mock mode only (never in production builds): no backend, so serve a sample forecast.
  if (process.env.REACT_APP_MOCK === 'true' && process.env.NODE_ENV !== 'production') {
    const { mockForecast } = await import('../../mocks/forecastMock');
    const done = mockForecast(body?.product);
    onFigures?.(done.figures);
    return done;
  }
  let result = null;
  await postEventStream('/ai/forecast', body, {
    signal,
    onEvent: (event, data) => {
      if (event === 'figures') onFigures?.(data);
      else if (event === 'result') result = data;
    },
  });
  if (!result) throw toError('The forecast ended before it finished.', 502);
  return result;
}
