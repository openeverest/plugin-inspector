import { useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { UIEvent } from 'react';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import CloseIcon from '@mui/icons-material/Close';
import ContentCopyOutlinedIcon from '@mui/icons-material/ContentCopyOutlined';
import DownloadIcon from '@mui/icons-material/Download';
import SearchIcon from '@mui/icons-material/Search';
import {
  Alert,
  Box,
  Button,
  FormControl,
  FormControlLabel,
  IconButton,
  InputAdornment,
  InputLabel,
  MenuItem,
  Paper,
  Select,
  Stack,
  Switch,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { InstanceTarget } from 'api/inspector-api';
import { StatusIndicator } from 'components/status-indicator/status-indicator';
import { SUNKEN_SURFACE_SX } from 'components/surface.constants';
import { useComponentLogsStream } from 'hooks/useComponentLogsStream';
import { InstanceComponent, LogsSelection } from 'types/components.types';
import {
  containerHasLogs,
  defaultLogContainer,
  hasLogs,
  isCompletedInit,
  isCompletedPod,
} from 'utils/component-status.utils';
import {
  COPY_FEEDBACK_MS,
  LOGS_MAX_HEIGHT,
  LOGS_MIN_HEIGHT,
  STREAM_BASE_STATUS,
} from './logs-panel.constants';
import { Messages } from './logs-panel.messages';
import { downloadText, filterLogLines, isScrolledToEnd } from './logs-panel.utils';

interface LogsPanelProps {
  target: InstanceTarget;
  components: InstanceComponent[];
  selection: LogsSelection;
  onSelectionChange: (selection: LogsSelection) => void;
  filter: string;
  onFilterChange: (filter: string) => void;
  onClose: () => void;
}

// What was on screen when the user scrolled up, and the view it belongs to.
interface FrozenView {
  view: string;
  text: string;
}

export const LogsPanel = ({
  target,
  components,
  selection,
  onSelectionChange,
  filter,
  onFilterChange,
  onClose,
}: LogsPanelProps) => {
  const [previous, setPrevious] = useState(false);
  const [copied, setCopied] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [frozen, setFrozen] = useState<FrozenView | null>(null);
  const logsRef = useRef<HTMLDivElement>(null);

  const pods = useMemo(() => components.filter(hasLogs), [components]);
  const pod = components.find((c) => c.name === selection.pod);
  // A pod that is being replaced is gone or has no logs for a moment. Keep the
  // container, so the logs stay on screen and following resumes with the new pod.
  const lastContainer = useRef<string>();
  const containerName =
    selection.container ??
    (pod && defaultLogContainer(pod.containers)?.name) ??
    lastContainer.current;
  lastContainer.current = containerName;
  const container = pod?.containers.find((c) => c.name === containerName);
  const containers =
    pod?.containers.filter((c) => containerHasLogs(c) || c.name === containerName) ?? [];

  const { logs, state, error, getFullLogs } = useComponentLogsStream(target, selection.pod, {
    container: containerName,
    previous,
    enabled: !!containerName,
    finished: !!pod && !!container && (isCompletedPod(pod) || isCompletedInit(container)),
  });
  // Refiltering up to 10k lines per keystroke shouldn't block typing.
  const deferredFilter = useDeferredValue(filter);
  const filtered = useMemo(() => filterLogLines(logs, deferredFilter), [logs, deferredFilter]);
  const isFiltering = deferredFilter.trim() !== '';

  // New lines would move the text away from someone reading further up, so the
  // view stays as it was until they return to the end or look at something else.
  const view = `${containerName}/${previous}/${deferredFilter}`;
  const isFrozen = frozen?.view === view;
  const text = isFrozen ? frozen.text : filtered.text;

  const scrollToEnd = () => {
    if (logsRef.current) {
      logsRef.current.scrollTop = logsRef.current.scrollHeight;
    }
  };

  useLayoutEffect(() => {
    if (!isFrozen) {
      scrollToEnd();
    }
  }, [text, isFrozen]);

  const handleScroll = (e: UIEvent<HTMLDivElement>) => {
    if (isScrolledToEnd(e.currentTarget)) {
      setFrozen(null);
    } else if (!isFrozen) {
      setFrozen({ view, text });
    }
  };

  // Copy/download export what the user sees: the filter applies to the full logs too.
  const exportLogs = async (action: (text: string) => Promise<void> | void) => {
    setExportError(null);
    try {
      await action(filterLogLines(await getFullLogs(), filter).text);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCopy = () =>
    exportLogs(async (exported) => {
      // Browsers only offer the clipboard on HTTPS and localhost.
      if (!navigator.clipboard) {
        throw new Error(Messages.noClipboard);
      }
      await navigator.clipboard.writeText(exported);
      setCopied(true);
      setTimeout(() => setCopied(false), COPY_FEEDBACK_MS);
    });

  const handleDownload = () =>
    exportLogs((exported) =>
      downloadText(
        exported,
        Messages.fileName(target.instanceName, selection.pod, containerName ?? '')
      )
    );

  const renderBody = () => {
    if (!logs) {
      return (
        <Typography sx={{ color: 'text.secondary' }}>
          {state === 'connecting' ? Messages.connecting : Messages.noLogs}
        </Typography>
      );
    }
    if (isFiltering && !text) {
      return (
        <Typography sx={{ color: 'text.secondary' }}>
          {Messages.noMatches(deferredFilter.trim())}
        </Typography>
      );
    }
    return (
      <Typography
        component="pre"
        sx={{
          fontFamily: 'monospace',
          fontSize: '0.875rem',
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
          m: 0,
        }}
      >
        {text}
      </Typography>
    );
  };

  return (
    <Paper variant="outlined" sx={{ p: 2 }} data-testid="logs-panel">
      <Stack direction="row" sx={{ alignItems: 'center', gap: 2, flexWrap: 'wrap', mb: 2 }}>
        <Typography variant="h6">{Messages.title}</Typography>
        <FormControl size="small" sx={{ minWidth: 250 }}>
          <InputLabel id="inspector-pod-select-label">{Messages.pod}</InputLabel>
          <Select
            labelId="inspector-pod-select-label"
            label={Messages.pod}
            value={pods.some((c) => c.name === selection.pod) ? selection.pod : ''}
            onChange={(e) => onSelectionChange({ pod: e.target.value })}
          >
            {pods.map((c) => (
              <MenuItem key={c.name} value={c.name}>
                {c.component ? `${c.name} (${c.component})` : c.name}
              </MenuItem>
            ))}
          </Select>
        </FormControl>
        {containers.length > 0 && (
          <FormControl size="small" sx={{ minWidth: 250 }}>
            <InputLabel id="inspector-container-select-label">{Messages.container}</InputLabel>
            <Select
              labelId="inspector-container-select-label"
              label={Messages.container}
              value={container?.name ?? ''}
              onChange={(e) =>
                onSelectionChange({ pod: selection.pod, container: e.target.value })
              }
            >
              {containers.map((c) => (
                <MenuItem key={c.name} value={c.name}>
                  {c.name}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
        )}
        <Tooltip title={Messages.previousHint}>
          <FormControlLabel
            control={
              <Switch
                checked={previous}
                disabled={!previous && !container?.restarts}
                onChange={(_, checked) => setPrevious(checked)}
              />
            }
            label={Messages.previous}
          />
        </Tooltip>
        {state !== 'idle' && !previous && (
          <StatusIndicator status={STREAM_BASE_STATUS[state]} label={Messages.state[state]} />
        )}
        <Box sx={{ display: 'flex', gap: 1, ml: 'auto' }}>
          {logs && (
            <>
              <Tooltip title={copied ? Messages.copied : Messages.copy}>
                <IconButton size="small" onClick={handleCopy} aria-label={Messages.copy}>
                  <ContentCopyOutlinedIcon />
                </IconButton>
              </Tooltip>
              <Tooltip title={Messages.download}>
                <IconButton size="small" onClick={handleDownload} aria-label={Messages.download}>
                  <DownloadIcon />
                </IconButton>
              </Tooltip>
            </>
          )}
          <Tooltip title={Messages.close}>
            <IconButton size="small" onClick={onClose} aria-label={Messages.close}>
              <CloseIcon />
            </IconButton>
          </Tooltip>
        </Box>
      </Stack>
      <Stack direction="row" sx={{ alignItems: 'center', gap: 2, mb: 1 }}>
        <TextField
          size="small"
          placeholder={Messages.filter}
          value={filter}
          onChange={(e) => onFilterChange(e.target.value)}
          sx={{ width: 380 }}
          slotProps={{
            htmlInput: { 'aria-label': Messages.filter },
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon fontSize="small" />
                </InputAdornment>
              ),
              endAdornment: filter && (
                <InputAdornment position="end">
                  <IconButton
                    size="small"
                    onClick={() => onFilterChange('')}
                    aria-label={Messages.clearFilter}
                  >
                    <CloseIcon fontSize="small" />
                  </IconButton>
                </InputAdornment>
              ),
            },
          }}
        />
        {isFiltering && logs && (
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>
            {Messages.matchCount(filtered.matched, filtered.total)}
          </Typography>
        )}
      </Stack>
      {!pod && (
        <Alert severity="info" sx={{ mb: 1 }}>
          {Messages.noPod}
        </Alert>
      )}
      {pod && error && (
        <Alert severity="error" sx={{ mb: 1 }}>
          {Messages.loadFailed(error.message)}
        </Alert>
      )}
      {exportError && (
        <Alert severity="error" sx={{ mb: 1 }} onClose={() => setExportError(null)}>
          {Messages.exportFailed(exportError)}
        </Alert>
      )}
      <Box sx={{ position: 'relative' }}>
        <Box
          ref={logsRef}
          onScroll={handleScroll}
          data-testid="logs-output"
          sx={{
            ...SUNKEN_SURFACE_SX,
            minHeight: LOGS_MIN_HEIGHT,
            maxHeight: LOGS_MAX_HEIGHT,
            overflow: 'auto',
            p: 1.5,
          }}
        >
          {renderBody()}
        </Box>
        {isFrozen && (
          <Button
            size="small"
            variant="contained"
            startIcon={<ArrowDownwardIcon />}
            onClick={() => setFrozen(null)}
            sx={{ position: 'absolute', bottom: 12, right: 24 }}
          >
            {Messages.jumpToLatest}
          </Button>
        )}
      </Box>
    </Paper>
  );
};
