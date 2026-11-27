const sampleMessageCallback = async ({ context, say, logger }) => {
  try {
    const greeting = context.matches[0].toLowerCase();

    const responses = {
      hi: 'Cześć! 👋',
      hello: 'Witaj! Jestem bot.',
      hey: 'Hej! Miło Cię widzieć!',
    };

    await say(responses[greeting] || 'Cześć!');
  } catch (error) {
    logger.error(error);
  }
};

export { sampleMessageCallback };
