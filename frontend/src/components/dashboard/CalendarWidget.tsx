import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Plus, X } from 'lucide-react';
import {
  startOfMonth, endOfMonth, startOfWeek, endOfWeek,
  eachDayOfInterval, format, isSameMonth,
  isToday, addMonths, subMonths,
} from 'date-fns';
import { eventsApi, localDateKey, localTimeLabel, deviceTimeZone } from '@forge/sdk';
import type { EventInstance } from '@forge/sdk';
import { logger } from '../../utils/logger.ts';
import { notifyDataChanged, useOnDataChanged } from '../../state/dataChanges.ts';

// Events carry no colour of their own; every dot uses the widget's original default.
const EVENT_COLOR = '#3b82f6';
const DAY_HEADERS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

// The visible grid: whole weeks (Sunday first) around the month.
function gridRange(month: Date) {
  return { start: startOfWeek(startOfMonth(month)), end: endOfWeek(endOfMonth(month)) };
}

function timeLabel(inst: EventInstance): string {
  if (inst.allDay) return 'All day';
  const start = localTimeLabel(inst.startUtc);
  return inst.endUtc > inst.startUtc ? `${start} - ${localTimeLabel(inst.endUtc)}` : start;
}

export function CalendarWidget() {
  const navigate = useNavigate();
  const [currentMonth, setCurrentMonth] = useState(new Date());
  const [instances, setInstances] = useState<EventInstance[]>([]);
  const [selectedDay, setSelectedDay] = useState<Date | null>(null);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [loading, setLoading] = useState(true);
  const [createError, setCreateError] = useState<string | null>(null);

  // Create form state ('YYYY-MM-DDTHH:MM' wall-clock in the browser's zone)
  const [formTitle, setFormTitle] = useState('');
  const [formStartTime, setFormStartTime] = useState('');
  const [formEndTime, setFormEndTime] = useState('');
  const [formDescription, setFormDescription] = useState('');

  const fetchEvents = useCallback(async () => {
    const range = gridRange(currentMonth);
    try {
      const data = await eventsApi.instances({
        from: range.start.toISOString(),
        to: range.end.toISOString(),
        limit: 500,
      });
      setInstances(data.instances);
    } catch (err) {
      logger.error('dashboard', 'Calendar fetch failed', err);
    } finally {
      setLoading(false);
    }
  }, [currentMonth]);

  useEffect(() => {
    fetchEvents();
  }, [fetchEvents]);

  // AC-127: an event added in My day or on the Calendar page shows here without a reload.
  useOnDataChanged('events', () => void fetchEvents());

  const days = eachDayOfInterval(gridRange(currentMonth));

  const getEventsForDay = (day: Date) => {
    const key = format(day, 'yyyy-MM-dd');
    return instances.filter((inst) => localDateKey(inst.startUtc) === key);
  };

  const handleDayClick = (day: Date) => {
    setSelectedDay(day);
    setShowCreateForm(false);
  };

  const handleCreateClick = () => {
    if (!selectedDay) return;
    setFormTitle('');
    setFormDescription('');
    setCreateError(null);
    setFormStartTime(format(selectedDay, "yyyy-MM-dd'T'10:00"));
    setFormEndTime(format(selectedDay, "yyyy-MM-dd'T'11:00"));
    setShowCreateForm(true);
  };

  const endBeforeStart = formEndTime !== '' && formEndTime < formStartTime;

  const handleCreate = async () => {
    if (!formTitle.trim() || !formStartTime || endBeforeStart) return;
    try {
      await eventsApi.create({
        title: formTitle.trim(),
        description: formDescription,
        startLocal: formStartTime,
        endLocal: formEndTime || formStartTime,
        timezone: deviceTimeZone(),
      });
      setShowCreateForm(false);
      notifyDataChanged('events');
    } catch (err) {
      logger.error('dashboard', 'Failed to create event', err);
      setCreateError(err instanceof Error ? err.message : 'Could not create the event.');
    }
  };

  // Recurring occurrences share their series' id, so this opens the whole event for editing.
  const openEvent = (eventId: number) => navigate(`/calendar/${eventId}`);

  const dayEvents = selectedDay ? getEventsForDay(selectedDay) : [];

  // Selected day detail / create form
  if (showCreateForm && selectedDay) {
    return (
      <div className="flex flex-col h-full gap-2">
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium text-text-primary">New Event</span>
          <button onClick={() => setShowCreateForm(false)} className="p-1 text-text-muted hover:text-text-primary">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
        <input
          type="text"
          value={formTitle}
          onChange={(e) => setFormTitle(e.target.value)}
          placeholder="Event title"
          className="px-2 py-1.5 text-xs bg-surface-primary border border-border-default rounded-md text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
          autoFocus
        />
        <div className="flex gap-2">
          <input
            type="datetime-local"
            value={formStartTime}
            onChange={(e) => setFormStartTime(e.target.value)}
            className="flex-1 px-2 py-1.5 text-xs bg-surface-primary border border-border-default rounded-md text-text-primary focus:outline-none focus:ring-1 focus:ring-accent"
          />
          <input
            type="datetime-local"
            value={formEndTime}
            onChange={(e) => setFormEndTime(e.target.value)}
            className="flex-1 px-2 py-1.5 text-xs bg-surface-primary border border-border-default rounded-md text-text-primary focus:outline-none focus:ring-1 focus:ring-accent"
          />
        </div>
        <textarea
          value={formDescription}
          onChange={(e) => setFormDescription(e.target.value)}
          placeholder="Description (optional)"
          rows={2}
          className="px-2 py-1.5 text-xs bg-surface-primary border border-border-default rounded-md text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent resize-none"
        />
        {(createError || endBeforeStart) && (
          <p className="text-[10px] text-error">
            {endBeforeStart ? 'End must be on or after start.' : createError}
          </p>
        )}
        <button
          onClick={handleCreate}
          disabled={!formTitle.trim() || endBeforeStart}
          className="px-3 py-1.5 text-xs font-medium bg-accent text-on-accent rounded-md hover:bg-accent/80 disabled:opacity-50"
        >
          Create Event
        </button>
      </div>
    );
  }

  if (selectedDay) {
    return (
      <div className="flex flex-col h-full gap-2">
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium text-text-primary">{format(selectedDay, 'MMM d, yyyy')}</span>
          <button onClick={() => setSelectedDay(null)} className="p-1 text-text-muted hover:text-text-primary">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
        <div className="flex-1 overflow-auto space-y-1">
          {dayEvents.map((inst) => (
            <button
              key={`${inst.eventId}-${inst.startUtc}`}
              onClick={() => openEvent(inst.eventId)}
              className="w-full flex items-center gap-2 py-1.5 px-2 rounded bg-surface-primary text-left hover:bg-surface-elevated"
            >
              <div className="w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: EVENT_COLOR }} />
              <div className="flex-1 min-w-0">
                <p className="text-xs font-medium text-text-primary truncate">{inst.title}</p>
                <p className="text-[10px] text-text-muted">{timeLabel(inst)}</p>
              </div>
            </button>
          ))}
          {dayEvents.length === 0 && <p className="text-xs text-text-muted text-center py-4">No events</p>}
        </div>
        <button
          onClick={handleCreateClick}
          className="flex items-center justify-center gap-1 px-3 py-1.5 text-xs font-medium bg-accent text-on-accent rounded-md hover:bg-accent/80"
        >
          <Plus className="w-3 h-3" />
          New Event
        </button>
      </div>
    );
  }

  // Month grid view
  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between mb-2">
        <button onClick={() => setCurrentMonth((m) => subMonths(m, 1))} className="p-1 text-text-muted hover:text-text-primary">
          <ChevronLeft className="w-4 h-4" />
        </button>
        <span className="text-sm font-medium text-text-primary">{format(currentMonth, 'MMMM yyyy')}</span>
        <div className="flex items-center gap-1">
          <button
            onClick={() => setCurrentMonth(new Date())}
            className="px-1.5 py-0.5 text-[10px] text-text-muted hover:text-text-primary"
          >
            Today
          </button>
          <button onClick={() => setCurrentMonth((m) => addMonths(m, 1))} className="p-1 text-text-muted hover:text-text-primary">
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {loading ? (
        <div className="flex items-center justify-center flex-1">
          <div className="w-5 h-5 border-2 border-border-default border-t-accent rounded-full animate-spin" />
        </div>
      ) : (
        <>
          <div className="grid grid-cols-7 mb-1">
            {DAY_HEADERS.map((d) => (
              <div key={d} className="text-center text-[10px] text-text-muted font-medium py-0.5">
                {d}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7 flex-1 auto-rows-fr">
            {days.map((day) => {
              const dayEv = getEventsForDay(day);
              const inMonth = isSameMonth(day, currentMonth);
              const today = isToday(day);

              return (
                <button
                  key={day.toISOString()}
                  onClick={() => handleDayClick(day)}
                  className={`flex flex-col items-center py-0.5 rounded text-[11px] transition-colors hover:bg-surface-primary ${
                    !inMonth ? 'text-text-muted/50' : 'text-text-primary'
                  } ${today ? 'bg-accent/10 font-bold' : ''}`}
                >
                  <span>{format(day, 'd')}</span>
                  {dayEv.length > 0 && (
                    <div className="flex gap-0.5 mt-0.5">
                      {dayEv.slice(0, 3).map((inst) => (
                        <div
                          key={`${inst.eventId}-${inst.startUtc}`}
                          className="w-1 h-1 rounded-full"
                          style={{ backgroundColor: EVENT_COLOR }}
                        />
                      ))}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
