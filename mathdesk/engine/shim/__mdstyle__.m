## Reads a MATLAB-style format such as "r--o" into colour, line and marker.
function [color, line, marker] = __mdstyle__ (fmt)
  color = ""; line = ""; marker = "";
  if (any (strfind (fmt, "--")))
    line = "--"; fmt = strrep (fmt, "--", "");
  elseif (any (strfind (fmt, "-.")))
    line = "-."; fmt = strrep (fmt, "-.", "");
  endif
  for c = fmt
    if (any (c == "rgbcmykw"))
      color = c;
    elseif (any (c == ".ox+*sdv^<>ph"))
      marker = c;
    elseif (c == "-" || c == ":")
      line = c;
    else
      error ("plot: unknown format character '%s' in '%s'", c, fmt);
    endif
  endfor
endfunction
