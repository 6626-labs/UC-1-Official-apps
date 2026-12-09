## -*- texinfo -*-
## @deftypefn {} {} help (@var{name})
## Show the help text of a function. Math Desk's own help: it reads the
## comment block at the top of the function's file, since Octave's help
## needs makeinfo, which this build does not have.
## @end deftypefn
function help (name)
  if (nargin < 1)
    printf ("Type a function name after help, for example help plot.\n");
    return;
  endif
  name = strtrim (name);
  path = "";
  if (exist (name, "file") == 2)
    path = which (name);
  endif
  if (isempty (path))
    ## A search through the load path, for functions in subfolders.
    dirs = strsplit (path (), pathsep ());
    for k = 1:numel (dirs)
      cand = fullfile (dirs{k}, [name ".m"]);
      if (exist (cand, "file") == 2)
        path = cand;
        break;
      endif
    endfor
  endif
  if (isempty (path))
    printf ("'%s' is not a function Math Desk knows about. Check the spelling.\n", name);
    return;
  endif
  text = fileread (path);
  lines = strsplit (text, "\n");
  block = {};
  started = false;
  for k = 1:numel (lines)
    t = strtrim (lines{k});
    if (strncmp (t, "%", 1) || strncmp (t, "#", 1))
      started = true;
      while (! isempty (t) && any (t(1) == "%#"))
        t = t(2:end);
      endwhile
      if (strncmp (t, " ", 1)) t = t(2:end); endif
      if (! strcmp (strtrim (t), "-*- texinfo -*-"))
        block{end+1} = t;
      endif
    else
      break;
    endif
  endfor
  printf ("%s\n", help_plain (strjoin (block, "\n")));
endfunction

function s = help_plain (s)
  ## Keeps the words of texinfo and drops its commands.
  s = regexprep (s, "@(var|code|qcode|dots)\\{([^{}]*)\\}", "$2");
  s = regexprep (s, "@(deftypefnx?|end deftypefnx?|end deftypefn|example|end example|seealso|texinfo)[^\\n]*", "");
  s = regexprep (s, "@end [a-z]+", "");
  s = strrep (s, "@@", "@");
  s = regexprep (s, "@\\{", "{");
  s = regexprep (s, "@\\}", "}");
  s = regexprep (s, "\n{3,}", "\n\n");
  s = strtrim (s);
endfunction
