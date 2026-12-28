export const Messages = {
  lastExit: (reason: string | undefined, exitCode: number, age: string) =>
    `Last exit: ${reason ? `${reason} (${exitCode})` : exitCode}${age ? `, ${age}` : ''}`,
};
