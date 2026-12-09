## JSON text for numbers, text, logicals, cells and scalar structs. This
## Octave build has no jsonencode. NaN and Inf become null.
function s = __mdjson__ (v)
  if (ischar (v))
    t = strrep (v, "\\", "\\\\");
    t = strrep (t, "\"", "\\\"");
    t = strrep (t, "\n", "\\n");
    t = strrep (t, "\t", "\\t");
    s = ["\"" t "\""];
  elseif (islogical (v) && isscalar (v))
    if (v) s = "true"; else s = "false"; endif
  elseif (isnumeric (v) || islogical (v))
    v = double (v);
    if (isempty (v))
      s = "[]";
    elseif (isscalar (v))
      s = __mdnum__ (v);
    elseif (isvector (v))
      s = ["[" __mdnum__(v(:).') "]"];
    else
      rowsText = cell (1, rows (v));
      for i = 1:rows (v)
        rowsText{i} = ["[" __mdnum__(v(i,:)) "]"];
      endfor
      s = ["[" strjoin(rowsText, ",") "]"];
    endif
  elseif (iscell (v))
    parts = cellfun (@__mdjson__, v(:).', "UniformOutput", false);
    s = ["[" strjoin(parts, ",") "]"];
  elseif (isstruct (v) && isscalar (v))
    keys = fieldnames (v);
    parts = cell (1, numel (keys));
    for i = 1:numel (keys)
      parts{i} = [__mdjson__(keys{i}) ":" __mdjson__(v.(keys{i}))];
    endfor
    s = ["{" strjoin(parts, ",") "}"];
  else
    error ("__mdjson__: cannot encode a value of class %s", class (v));
  endif
endfunction

function s = __mdnum__ (v)
  s = sprintf ("%.10g,", v);
  s(end) = [];
  s = regexprep (s, "-?Inf|NaN", "null");
endfunction
