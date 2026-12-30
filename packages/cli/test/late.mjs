// Loaded before the program by the tests in a real terminal: the process hears late that it went on after it was stopped, as a very
// busy computer can make it.
const { on, off } = process;
const delayed = new Map();
process.on = (event, listener) => {
  if (event !== 'SIGCONT') return on.call(process, event, listener);
  delayed.set(listener, () => setTimeout(listener, 40));
  return on.call(process, event, delayed.get(listener));
};
process.off = (event, listener) => off.call(process, event, delayed.get(listener) ?? listener);
