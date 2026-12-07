export const lokiBody = (timestamp, level, message) => {
  return {
    streams: [
      {
        stream: {
          level,
          app: 'plavno-nova',
        },
        values: [[timestamp, { level, message }]],
      },
    ],
  };
};
