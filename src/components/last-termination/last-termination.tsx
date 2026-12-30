import { Typography } from '@mui/material';
import { formatDistanceToNowStrict, isValid } from 'date-fns';
import { Termination } from 'types/components.types';
import { Messages } from './last-termination.messages';

interface LastTerminationProps {
  termination?: Termination;
}

/** Why the container last restarted, e.g. "Last exit: OOMKilled (137), 5 minutes ago". */
export const LastTermination = ({ termination }: LastTerminationProps) => {
  if (!termination) {
    return null;
  }
  const { reason, exitCode, finished } = termination;
  const date = finished ? new Date(finished) : null;
  const age = date && isValid(date) ? formatDistanceToNowStrict(date, { addSuffix: true }) : '';
  const text = Messages.lastExit(reason, exitCode, age);

  return (
    <Typography
      variant="caption"
      title={text}
      noWrap
      sx={{ display: 'block', color: exitCode === 0 ? 'text.secondary' : 'error.main' }}
    >
      {text}
    </Typography>
  );
};
